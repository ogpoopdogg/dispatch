/* Texts typed on a computer wait in dispatch_settings/sms_out/<id> until the main phone
   (the app's Settings > Main phone, saved in dispatch_settings/main_phone) sends them.
   App open: the app takes and sends them itself. App closed: notifyMainPhoneOnText takes the text for
   the main phone and sends it a silent push; the phone's MainPhoneMessagingService sends it and
   reports back to textResult. A phone on an older APK (no bg in main_phone) gets a "Tap to send" alert. */
'use strict';

// Waits this long first: an open app takes the text in a second or two, and then nothing else is needed
const MAIN_PHONE_GRACE_MS = 3000;
const RESULT_STATUSES = new Set(['sent', 'failed', 'unsure']);

/** The alert for a text still waiting for a main phone on an older APK, or null when none should go. */
function mainPhoneAlert(entry, main, mainIsStaff) {
  if (!entry || entry.status !== 'waiting') return null;
  if (!main || !main.token || !mainIsStaff) return null;
  const who = entry.driver ? ` to ${entry.driver}` : '';
  const job = entry.ref_no ? ` #${entry.ref_no}` : ' a text';
  return { title: 'Tap to send', body: `The computer is sending${job}${who} from this phone. Tap to send it.` };
}

/** Transaction step: takes a waiting text for the main phone's silent push (undefined = leave it alone). */
function takeForPush(cur, main, key, now) {
  if (cur === null) return null; // not loaded yet: the server answers with the real one
  if (!cur || cur.status !== 'waiting') return undefined;
  return Object.assign({}, cur, { status: 'sending', phone: main.dev, via: 'push', key, picked_at: now });
}

/** The update the phone's report makes, or null when it doesn't match the text it was given. */
function resultUpdate(entry, body, now) {
  if (!entry || !body || entry.status !== 'sending' || entry.via !== 'push') return null;
  if (typeof body.key !== 'string' || !body.key || body.key !== entry.key) return null;
  if (!RESULT_STATUSES.has(body.status)) return null;
  const err = typeof body.err === 'string' ? body.err.slice(0, 300) : '';
  return { status: body.status, err: body.status === 'sent' ? null : err || null, done_at: now };
}

module.exports = { mainPhoneAlert, takeForPush, resultUpdate, MAIN_PHONE_GRACE_MS };
