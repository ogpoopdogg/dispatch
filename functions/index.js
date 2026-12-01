/* E&C Dispatch – push notifications.
   Sends a push notification to every signed-in staff phone when a customer
   request arrives, is changed or is cancelled, so the alert shows even when
   the app is closed or the phone is locked.

   Phones save their push token under push_tokens/<uid>/<key> when a staff
   member signs in to the app (see setupPush in index.html). */
'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const { beforeUserCreated, HttpsError } = require('firebase-functions/v2/identity');
const { setGlobalOptions } = require('firebase-functions/v2');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

admin.initializeApp();

// The default Realtime Database (…-default-rtdb.firebaseio.com) lives in us-central1;
// database triggers have to run in the same region as the database.
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

// Must match ALERT_CHANNEL_ID in android/app/src/main/java/com/eandc/dispatch/MainActivity.java
const ANDROID_CHANNEL_ID = 'dispatch_alerts_v1';

// Tokens FCM reports as gone for good (app uninstalled, data cleared, token rotated)
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token'
]);

const { describeChange, describeMessage } = require('./alerts');
const { reminderFor, inHours, workingNow, localParts, TIME_ZONE } = require('./reminders');
const { historyKey, missingKeys } = require('./history');
const { customerAlertForRequest, customerAlertForMessage, recipientsFor, generalRecipients, handOverTo } = require('./customer');
const { isStaffEmail, emailKey, signUpRefusal } = require('./signup');
const { mainPhoneAlert, takeForPush, resultUpdate, MAIN_PHONE_GRACE_MS } = require('./textrelay');
const crypto = require('crypto');

/** Collects push tokens for staff (staff/<uid> === true), optionally for one person only. */
async function staffTokens(onlyUid) {
  const db = admin.database();
  const [staffSnap, tokensSnap] = await Promise.all([
    db.ref('staff').once('value'),
    db.ref(onlyUid ? `push_tokens/${onlyUid}` : 'push_tokens').once('value')
  ]);
  const staff = staffSnap.val() || {};
  const byUid = onlyUid ? { [onlyUid]: tokensSnap.val() || {} } : tokensSnap.val() || {};
  const out = [];
  for (const [uid, devices] of Object.entries(byUid)) {
    if (staff[uid] !== true) continue;
    for (const [key, d] of Object.entries(devices || {})) {
      if (d && d.token) out.push({ token: d.token, path: `push_tokens/${uid}/${key}` });
    }
  }
  return out;
}

async function send(targets, { title, body, tag, data }) {
  if (!targets.length) { logger.info('No staff phones registered for push'); return; }
  const db = admin.database();
  for (let i = 0; i < targets.length; i += 500) { // FCM accepts up to 500 tokens per call
    const batch = targets.slice(i, i + 500);
    const res = await admin.messaging().sendEachForMulticast({
      tokens: batch.map((t) => t.token),
      notification: { title, body },
      data,
      android: {
        priority: 'high', // delivered immediately, even when the phone is dozing
        notification: {
          channelId: ANDROID_CHANNEL_ID,
          icon: 'ic_stat_dispatch',
          color: '#FFD100',
          sound: 'dispatch_alarm', // Android 7 and older; newer phones use the channel's sound
          tag, // a later alert for the same request replaces the earlier one
          priority: 'max',
          visibility: 'public'
        }
      },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } }
    });
    const dead = [];
    res.responses.forEach((r, j) => {
      if (r.success) return;
      const code = r.error && r.error.code;
      if (DEAD_TOKEN_CODES.has(code)) dead.push(db.ref(batch[j].path).remove());
      else logger.warn('Push failed', { code, message: r.error && r.error.message });
    });
    await Promise.all(dead);
    logger.info(`Push "${title}": ${res.successCount} sent, ${res.failureCount} failed, ${dead.length} stale tokens removed`);
  }
}

/* Staff alerts only go out while dispatch is working: Settings > Work hours (dispatch_settings/reminders),
   not on a Manitoba holiday or a day closed in Settings > Days closed. Anything that arrives outside them
   is picked up by the queue reminder (remindQueue) once the day starts. */
async function staffWorkingNow() {
  const db = admin.database();
  const now = Date.now();
  const [settingsSnap, daySnap] = await Promise.all([
    db.ref('dispatch_settings/reminders').once('value'),
    db.ref(`shop_calendar/${localParts(now).date}`).once('value')
  ]);
  return workingNow(settingsSnap.val(), now, daySnap.val());
}

exports.notifyStaffOnRequest = onValueWritten('/requests/{id}', async (event) => {
  const msg = describeChange(event.data.before.val(), event.data.after.val());
  if (!msg) return;
  if (!(await staffWorkingNow())) { logger.info(`Outside work hours: no alert for "${msg.title}"`); return; }
  const id = event.params.id;
  await send(await staffTokens(), {
    title: msg.title,
    body: msg.body,
    tag: `request-${id}`,
    data: { requestId: String(id), kind: msg.kind }
  });
});

// A customer wrote to dispatch from Request Pickup (messages/<id>). Tapping it opens that customer's conversation.
exports.notifyStaffOnMessage = onValueWritten('/messages/{id}', async (event) => {
  const after = event.data.after.val();
  if (!after || event.data.before.exists() || after.from !== 'customer') return;
  if (!(await staffWorkingNow())) return; // outside work hours: it waits in Messages
  const db = admin.database();
  const company = after.company_id ? (await db.ref(`companies/${after.company_id}/name`).once('value')).val() : null;
  const msg = describeMessage(null, after, company);
  if (!msg) return;
  await send(await staffTokens(), {
    title: msg.title,
    body: msg.body,
    tag: `msg-${after.company_id || event.params.id}`, // a newer message from the same customer replaces the older one
    data: { kind: 'message', companyId: String(after.company_id || ''), requestId: String(after.rid || '') }
  });
});

/* Texts typed on a computer wait in dispatch_settings/sms_out for the main phone (see textrelay.js).
   If the main phone hasn't taken one after a few seconds, its app is closed. A main phone on the new APK
   (main_phone.bg) gets the text in a silent push and sends it by itself (MainPhoneMessagingService), then
   reports to textResult. An older APK gets a "Tap to send" alert instead. */
exports.notifyMainPhoneOnText = onValueWritten('/dispatch_settings/sms_out/{id}', async (event) => {
  const after = event.data.after.val();
  if (!after || event.data.before.exists() || after.status !== 'waiting') return;
  await new Promise((ok) => setTimeout(ok, MAIN_PHONE_GRACE_MS));
  const db = admin.database();
  const id = event.params.id;
  const ref = db.ref(`dispatch_settings/sms_out/${id}`);
  const [nowSnap, mainSnap] = await Promise.all([ref.once('value'), db.ref('dispatch_settings/main_phone').once('value')]);
  const main = mainSnap.val();
  const staff = main && main.uid ? (await db.ref(`staff/${main.uid}`).once('value')).val() === true : false;
  if (!main || !main.token || !staff || !nowSnap.val() || nowSnap.val().status !== 'waiting') return;
  if (main.bg === true) {
    // Taken for this phone first, so the app (if it wakes up) and the computer can't send or cancel it too
    const key = crypto.randomBytes(16).toString('hex');
    const res = await ref.transaction((cur) => takeForPush(cur, main, key, Date.now()));
    const e = res.committed && res.snapshot.val();
    if (!e || e.status !== 'sending' || e.key !== key) return;
    const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
    try {
      await admin.messaging().send({
        token: main.token,
        data: { kind: 'sms_send', id: String(id), to: String(e.to || ''), body: String(e.body || ''), key, url: `https://us-central1-${project}.cloudfunctions.net/textResult` },
        android: { priority: 'high', ttl: 120000 } // silent, delivered at once even when the phone is dozing
      });
      logger.info('Text sent to the main phone to send', { id });
    } catch (err) {
      logger.warn('Main phone push failed', { code: err.code, message: err.message });
      if (DEAD_TOKEN_CODES.has(err.code)) await db.ref('dispatch_settings/main_phone/token').remove();
      await ref.update({ status: 'failed', err: 'The main phone couldn’t be reached. Open the app on it.', done_at: Date.now() });
    }
    return;
  }
  const alert = mainPhoneAlert(nowSnap.val(), main, staff);
  if (!alert) return;
  await send([{ token: main.token, path: 'dispatch_settings/main_phone/token' }], {
    title: alert.title,
    body: alert.body,
    tag: `sms-${id}`, // the app clears it once the text is sent
    data: { kind: 'sms', id: String(id) }
  });
});

// The main phone says whether a text it got by silent push went: POST { id, key, status, err }.
// Only the key that push carried can mark it, and only once.
exports.textResult = onRequest(async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const id = String(body.id || '');
  if (!/^[-_A-Za-z0-9]{10,40}$/.test(id)) { res.status(400).send('bad id'); return; }
  const ref = admin.database().ref(`dispatch_settings/sms_out/${id}`);
  let ok = false;
  await ref.transaction((cur) => {
    ok = false; // this step can run more than once: only the last one counts
    if (cur === null) return null;
    const upd = resultUpdate(cur, body, Date.now());
    if (!upd) return undefined;
    ok = true;
    return Object.assign({}, cur, upd);
  });
  res.status(ok ? 200 : 409).send(ok ? 'ok' : 'no match');
});

// "Send a test alert to this phone" in the app's Settings writes push_tests/<uid>
exports.sendTestPush = onValueWritten('/push_tests/{uid}', async (event) => {
  if (!event.data.after.exists()) return;
  const uid = event.params.uid;
  await send(await staffTokens(uid), {
    title: 'Test alert',
    body: 'Phone alerts are working. New requests will look and sound like this.',
    tag: 'test',
    data: { kind: 'test' }
  });
  await admin.database().ref(`push_tests/${uid}`).remove();
});

// Every 10 minutes during business hours (Settings > Queue reminders, saved in dispatch_settings/reminders),
// except on Manitoba holidays and days closed in Settings > Days closed:
// "Jobs waiting in queue: 25 min" while anything has waited 10 minutes or more.
exports.remindQueue = onSchedule({ schedule: 'every 10 minutes', timeZone: TIME_ZONE }, async () => {
  const db = admin.database();
  // Outside business hours, stop before reading the queue (this runs around the clock)
  const now = Date.now();
  const [settingsSnap, daySnap] = await Promise.all([
    db.ref('dispatch_settings/reminders').once('value'),
    db.ref(`shop_calendar/${localParts(now).date}`).once('value') // Settings > Days closed: holidays and days set closed get no reminders
  ]);
  const settings = settingsSnap.val(), today = daySnap.val();
  if (!inHours(settings, now, today)) return;
  const pendingSnap = await db.ref('requests').orderByChild('status').equalTo('new').once('value');
  const msg = reminderFor(pendingSnap.val(), settings, now, today);
  if (!msg) return;
  await send(await staffTokens(), { ...msg, tag: 'queue-reminder', data: { kind: 'reminder' } });
});

// Settings > Alerts in the app: how many staff phones get push alerts. A phone can only read its
// own push token, so this counts them here. Staff only (checked from the sign-in token).
exports.alertCheck = onRequest({ cors: true }, async (req, res) => {
  const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!m) { res.status(401).json({ error: 'Sign in first' }); return; }
  let uid;
  try { uid = (await admin.auth().verifyIdToken(m[1])).uid; } catch (e) { res.status(401).json({ error: 'Sign in again' }); return; }
  if ((await admin.database().ref(`staff/${uid}`).once('value')).val() !== true) { res.status(403).json({ error: 'Staff only' }); return; }
  const targets = await staffTokens();
  res.json({ phones: targets.length, people: new Set(targets.map((t) => t.path.split('/')[1])).size });
});

// Customer History: keep requests/<id>/company_created in step with company_id and the server's
// created_at (see history.js). The pickup app writes it too, from the phone's clock; this corrects it.
exports.stampHistoryKey = onValueWritten('/requests/{id}', async (event) => {
  const after = event.data.after.val();
  const key = historyKey(after);
  if (!key || after.company_created === key) return;
  await event.data.after.ref.transaction((cur) => {
    if (cur === null) return null; // deleted meanwhile (or not loaded yet; the transaction then retries)
    const k = historyKey(cur);
    if (!k || cur.company_created === k) return undefined; // nothing to do
    cur.company_created = k;
    return cur;
  });
});

// One-time fill of company_created on requests made before stampHistoryKey existed. When it's done
// it sets config/history_keys_ready, and the pickup app then loads History one period at a time.
// After that each run is one small read.
exports.fillHistoryKeys = onSchedule({ schedule: 'every 30 minutes', timeZone: TIME_ZONE }, async () => {
  const db = admin.database();
  if ((await db.ref('config/history_keys_ready').once('value')).val() === true) return;
  const up = missingKeys((await db.ref('requests').once('value')).val());
  const paths = Object.keys(up);
  for (let i = 0; i < paths.length; i += 500) {
    await db.ref('requests').update(Object.fromEntries(paths.slice(i, i + 500).map((p) => [p, up[p]])));
  }
  await db.ref('config/history_keys_ready').set(true);
  logger.info(`History keys filled in on ${paths.length} requests`);
});

/* Customer phone alerts (Request Pickup app). Each phone saves its token under customer_push/<uid>/<key>
   when the customer turns on alerts (Account > Phone alerts). Alerts are data-only: the pickup app's
   sw.js shows them, and tapping one opens that pickup (go = "req:<id>") or Messages (go = "messages"). */

/** Push tokens for these customers, only for people still in the company the pickup belongs to. */
async function customerTokens(uids, companyId) {
  const db = admin.database();
  const out = [];
  await Promise.all(uids.map(async (uid) => {
    const [cid, devices] = await Promise.all([
      db.ref(`users/${uid}/company_id`).once('value'),
      db.ref(`customer_push/${uid}`).once('value')
    ]);
    if (!companyId || cid.val() !== companyId) return;
    for (const [key, d] of Object.entries(devices.val() || {})) {
      if (d && d.token) out.push({ token: d.token, path: `customer_push/${uid}/${key}` });
    }
  }));
  return out;
}

async function sendToCustomers(targets, { title, body, tag, go }) {
  if (!targets.length) return;
  const db = admin.database();
  const res = await admin.messaging().sendEachForMulticast({
    tokens: targets.map((t) => t.token),
    data: { title, body, tag, go },
    webpush: { headers: { Urgency: 'high', TTL: String(24 * 3600) } }
  });
  const dead = [];
  res.responses.forEach((r, j) => {
    if (r.success) return;
    const code = r.error && r.error.code;
    if (DEAD_TOKEN_CODES.has(code)) dead.push(db.ref(targets[j].path).remove());
    else logger.warn('Customer push failed', { code, message: r.error && r.error.message });
  });
  await Promise.all(dead);
  logger.info(`Customer push "${title}": ${res.successCount} sent, ${res.failureCount} failed, ${dead.length} stale tokens removed`);
}

async function pickupRecipients(rid, request) {
  const msgs = (await admin.database().ref('messages').orderByChild('rid').equalTo(rid).once('value')).val();
  return recipientsFor(request, msgs);
}

// A pickup went to a driver, or dispatch removed it
exports.notifyCustomerOnRequest = onValueWritten('/requests/{id}', async (event) => {
  const after = event.data.after.val();
  const msg = customerAlertForRequest(event.data.before.val(), after);
  if (!msg) return;
  const id = event.params.id;
  const targets = await customerTokens(await pickupRecipients(id, after), after.company_id);
  await sendToCustomers(targets, { ...msg, tag: `req-${id}`, go: `req:${id}` });
});

// Dispatch wrote to a customer from the dispatch app's Messages
exports.notifyCustomerOnMessage = onValueWritten('/messages/{id}', async (event) => {
  const after = event.data.after.val();
  const msg = customerAlertForMessage(event.data.before.val(), after);
  if (!msg || !after.rid) return;
  // A general message (not about a pickup) goes to everyone in that company who wrote one,
  // or to the whole company if nobody has yet
  if (after.rid === 'general') {
    const cid = after.company_id;
    if (!cid) return;
    const db = admin.database();
    const [msgs, members] = await Promise.all([
      db.ref('messages').orderByChild('company_id').equalTo(cid).once('value'),
      db.ref(`companies/${cid}/members`).once('value')
    ]);
    const targets = await customerTokens(generalRecipients(msgs.val(), members.val()), cid);
    await sendToCustomers(targets, { ...msg, tag: `msg-general-${cid}`, go: 'messages' });
    return;
  }
  const request = (await admin.database().ref(`requests/${after.rid}`).once('value')).val();
  if (!request) return;
  const targets = await customerTokens(await pickupRecipients(after.rid, request), request.company_id);
  await sendToCustomers(targets, { ...msg, tag: `msg-${after.rid}`, go: 'messages' });
});

/* Staff logins (@ec.com) can't be made through the pickup app's public sign-up (signup.js).
   Needs Firebase Authentication with Identity Platform (APP-SETUP.md). */
exports.blockStaffEmailSignUp = beforeUserCreated(async (event) => {
  const email = (event.data && event.data.email) || '';
  if (!isStaffEmail(email)) return;
  const allowed = (await admin.database().ref(`config/ec_signup_allow/${emailKey(email)}`).once('value')).val();
  const why = signUpRefusal(email, allowed);
  if (!why) return;
  logger.warn('Refused an @ec.com sign-up', { email, ip: event.ipAddress || '' });
  throw new HttpsError('permission-denied', why);
});

// A customer asked to delete their account (Account in the pickup app): tell staff phones
exports.notifyStaffOnDeletionRequest = onValueWritten('/deletion_requests/{uid}', async (event) => {
  const after = event.data.after.val();
  if (!after || event.data.before.exists()) return;
  if (!(await staffWorkingNow())) return; // outside work hours: it waits in Settings
  await send(await staffTokens(), {
    title: 'Account deletion request',
    body: `${after.name || after.email || 'A customer'}${after.company_name ? ` (${after.company_name})` : ''} asked to delete their account. See Settings.`,
    tag: `delete-${event.params.uid}`,
    data: { kind: 'deletion' }
  });
});

/* Settings > Account deletion requests > Delete account in the dispatch app (staff only). Deletes the
   customer's login and personal details: users/<uid>, their phone alert tokens and read marks, their place
   in their company and the deletion request. An owner with coworkers hands the company to the coworker
   who joined first. Pickups and messages they sent stay in the company's history (the pickup app says so
   when they ask). POST with the staff member's sign-in token, body { uid }. */
exports.deleteCustomerAccount = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!m) { res.status(401).json({ error: 'Sign in first' }); return; }
  let staffUid;
  try { staffUid = (await admin.auth().verifyIdToken(m[1])).uid; } catch (e) { res.status(401).json({ error: 'Sign in again' }); return; }
  const db = admin.database();
  if ((await db.ref(`staff/${staffUid}`).once('value')).val() !== true) { res.status(403).json({ error: 'Staff only' }); return; }
  const uid = String((req.body && req.body.uid) || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) { res.status(400).json({ error: 'Which account?' }); return; }
  if ((await db.ref(`staff/${uid}`).once('value')).val() === true) { res.status(400).json({ error: 'That is a staff login. Remove it in the Firebase console instead.' }); return; }
  const up = {};
  const cid = (await db.ref(`users/${uid}/company_id`).once('value')).val();
  let handedTo = null;
  if (cid) {
    const company = (await db.ref(`companies/${cid}`).once('value')).val();
    const members = (company && company.members) || {};
    if (members[uid]) {
      up[`companies/${cid}/members/${uid}`] = null;
      if (company.owner_uid === uid) {
        const next = handOverTo(members, uid);
        if (next) {
          handedTo = next;
          up[`companies/${cid}/owner_uid`] = next;
          up[`companies/${cid}/members/${next}/role`] = 'owner';
        }
      }
      // Nobody left: the old join code stops working, so nobody can join and see its history
      if (!Object.keys(members).some((k) => k !== uid) && company.join_code) up[`join_codes/${company.join_code}`] = null;
    }
  }
  Object.assign(up, { [`users/${uid}`]: null, [`customer_push/${uid}`]: null, [`customer_read/${uid}`]: null, [`deletion_requests/${uid}`]: null });
  await db.ref().update(up);
  let login = 'deleted';
  try { await admin.auth().deleteUser(uid); } catch (e) { if (e.code === 'auth/user-not-found') login = 'already gone'; else throw e; }
  logger.info('Customer account deleted', { uid, by: staffUid, company: cid || '', handedTo: handedTo || '' });
  res.json({ ok: true, login, handedTo });
});
