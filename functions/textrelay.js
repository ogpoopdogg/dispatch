/* Texts typed on a computer wait in dispatch_settings/sms_out/<id> until the main phone
   (the app's Settings > Main phone, saved in dispatch_settings/main_phone) sends them.
   When the main phone's app is closed, it gets a "Tap to send" alert. */
'use strict';

// Waits this long before the alert: an open app takes the text in a second or two, and then no alert is needed
const MAIN_PHONE_GRACE_MS = 6000;

/** The alert for a text still waiting for the main phone, or null when none should go. */
function mainPhoneAlert(entry, main, mainIsStaff) {
  if (!entry || entry.status !== 'waiting') return null;
  if (!main || !main.token || !mainIsStaff) return null;
  const who = entry.driver ? ` to ${entry.driver}` : '';
  const job = entry.ref_no ? ` #${entry.ref_no}` : ' a text';
  return { title: 'Tap to send', body: `The computer is sending${job}${who} from this phone. Tap to send it.` };
}

module.exports = { mainPhoneAlert, MAIN_PHONE_GRACE_MS };
