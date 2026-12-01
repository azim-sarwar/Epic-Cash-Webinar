/**
 * Epic Cash Monthly Webinar: sign-up and invite sender (Google Apps Script).
 *
 * What it does: the webinar page sends it an email address. It saves the address in this
 * Google Sheet and emails that person a calendar invite for the next 12 monthly sessions.
 * The invite is a standard calendar file (.ics), so it opens in Outlook, Yahoo, Apple,
 * Gmail and any other calendar.
 *
 * Emails are sent by the Google account that publishes ("deploys") this script. They show
 * CONFIG.SEND_FROM as the sender once that address is set up in that account's Gmail under
 * Settings > Accounts > "Send mail as". If it is not set up there, no email is sent: nothing ever goes
 * out under the Google account's own address.
 */

/* ---------- Settings: the only lines to edit ---------- */
const CONFIG = {
  SENDER_NAME: 'Epic Cash Monthly Webinar', // name subscribers see as the sender
  SEND_FROM: 'info@epiccashnetwork.com', // address subscribers see as the sender; must be a Gmail "Send mail as" address of the sending account
  REPLY_TO: '',        // address replies should go to; empty = the sender address
  PAGE_URL: '',        // public address of the webinar page, once it is live; empty = not mentioned
  JOIN_URL: '',        // link to the live session; empty = "the join link is on the webinar page"
  SESSIONS: 12,        // how many monthly sessions the invite covers
  DURATION_MIN: 60,    // session length in minutes
  DAILY_CAP: 300,      // most invite emails per day (Google allows about 1,500 on Workspace, 100 on free Gmail)
  RESEND_HOURS: 24,    // the same address cannot be sent another invite within this many hours
  SHEET_NAME: 'Subscribers',

  // Consulting requests from consult.epiccashnetwork.com (see consult/index.html)
  CONSULT_BOOK_ID: '1RHF9KrvNtMm_z1SAL3t9-7LFHxpuJHLsEflehpZB2hg', // the separate Google Sheet "Epic Cash Consulting Requests" (the long code in its web address); empty = save in this sheet instead
  CONSULT_SHEET: 'Consulting requests', // tab the requests are saved in (created by itself the first time)
  // Who is emailed when a request arrives; several addresses: separate with commas. Empty = SEND_FROM.
  // Every consulting email (this alert and the visitor's confirmation) is sent FROM SEND_FROM and never from the Google
  // account's own address. If SEND_FROM stops being a "Send mail as" address of that account, the emails are not sent at all
  // (the request is still saved, and the sheet says the email failed) rather than going out under the personal address.
  CONSULT_NOTIFY: 'info@epiccashnetwork.com',
  CONSULT_DAILY_CAP: 100, // requests per day that get emails (the alert and the confirmation); later ones that day are still saved, without emails
  CONSULT_DAILY_HARD_CAP: 1000, // requests per day that are saved at all; beyond this the form refuses until the next day (the day changes at midnight UTC)
  CONSULT_CONFIRM_HOURS: 24, // the visitor's confirmation email goes to the same address at most once in this many hours
};
/* ------------------------------------------------------ */

const TZ = 'America/New_York';
const TITLE = 'Epic Cash Monthly Webinar';
const START_HOUR = 10; // 10 = 10:00 AM New York time (24-hour clock). Keep the same as START_HOUR in index.html
const HOSTS = 'Romain Daniellou and Jose Enrique Castellón, with Max Freeman, founder of Epic Cash, as guest';
// Where the webinar is streamed. Listed in the email and in the calendar entry. Keep the same as in api/calendar.js and index.html.
const CHANNELS = [
  ['YouTube', 'https://www.youtube.com/@EpicCashNetwork'],
  ['X', 'https://x.com/EpicCashNetwork'],
  ['Facebook', 'https://www.facebook.com/EpicCashNetwork'],
  ['Instagram', 'https://www.instagram.com/epic_cash_network/'],
  ['TikTok', 'https://www.tiktok.com/@epic_cash_network']
];
function channelLines_() { return CHANNELS.map(function (c) { return c[0] + ': ' + c[1]; }); }

/** The webinar page calls this with { "email": "..." }. */
function doPost(e) {
  let out;
  try {
    out = handle_(e);
  } catch (err) {
    console.error(err);
    out = { ok: false, error: 'server' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** Opening the web address in a browser shows this, to confirm the script is live. */
function doGet() {
  return ContentService.createTextOutput('Epic Cash webinar sign-up service is running.');
}

function handle_(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return { ok: false, error: 'email' }; }
  if (body.website) return { ok: true }; // hidden field filled in = a bot; pretend success, do nothing
  if (body.type === 'consult') return handleConsult_(body); // a consulting request, not a webinar sign-up

  const email = String(body.email || '').trim().toLowerCase();
  if (!isValidEmail_(email)) return { ok: false, error: 'email' };

  const lock = LockService.getScriptLock(); // one sign-up at a time, so nothing is counted or saved twice
  lock.waitLock(20000);
  try {
    const sheet = getSheet_();
    const now = new Date();
    const props = PropertiesService.getScriptProperties();
    const dayKey = 'sent_' + Utilities.formatDate(now, 'UTC', 'yyyyMMdd');
    const sentToday = Number(props.getProperty(dayKey) || 0);

    // Is this address already on the list?
    let row = 0, lastSent = null;
    const last = sheet.getLastRow();
    if (last > 1) {
      const values = sheet.getRange(2, 1, last - 1, 3).getValues();
      for (let i = 0; i < values.length; i++) {
        if (String(values[i][0]).toLowerCase() === email) { row = i + 2; lastSent = values[i][2]; break; }
      }
    }
    // Recently sent: do not send again. Stops the form being used to flood someone's inbox.
    if (row && lastSent && now.getTime() - new Date(lastSent).getTime() < CONFIG.RESEND_HOURS * 3600000) {
      return { ok: true, already: true };
    }
    if (sentToday >= CONFIG.DAILY_CAP) {
      if (!row) sheet.appendRow([email, now, '', 'waiting: daily limit reached, invite not sent']);
      return { ok: false, error: 'busy' };
    }

    // The address is saved even if the email cannot be sent (for example the sender address is no longer available),
    // so nobody is lost: the row says the invite was not sent, and the page offers the calendar buttons instead.
    let sent = true;
    try { sendInvite_(email, now); } catch (err) { console.error(err); sent = false; }
    if (!sent) {
      if (row) sheet.getRange(row, 4).setValue('invite not sent: the email failed');
      else sheet.appendRow([email, now, '', 'invite not sent: the email failed']);
      return { ok: false, error: 'nomail' };
    }
    props.setProperty(dayKey, String(sentToday + 1));
    if (row) {
      sheet.getRange(row, 3, 1, 2).setValues([[now, 'invite sent']]);
    } else {
      sheet.appendRow([email, now, now, 'invite sent']);
    }
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Consulting requests (consult.epiccashnetwork.com) ---------- */

const CONSULT_TOPICS = {
  course: 'The course + initial set-up ($5,000)',
  hourly: 'Consulting by the hour ($1,000 per hour)',
  unsure: 'Not sure yet'
};

/**
 * Makes typed text safe to store and to email: removes invisible control characters, limits the length,
 * and puts an apostrophe in front of anything a spreadsheet would run as a formula (= + - @).
 */
function cleanText_(value, max) {
  let t = String(value == null ? '' : value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return t;
}

/** The name, if it is a plain name (letters, spaces, hyphens, apostrophes). Anything else, such as a link or a slogan, is not used in the greeting. */
function safeGreetingName_(name) {
  const n = String(name || '').replace(/^'/, '').trim();
  return /^[\p{L}][\p{L} '\-]{1,39}$/u.test(n) ? n : '';
}

/**
 * Emails the visitor a confirmation that their consulting request arrived. Sent from CONFIG.SEND_FROM, or not at all.
 * Only fixed wording goes in, plus their name (if it is a plain name), the choice they picked from the list, and the time.
 * The message they typed is never included, so the form cannot be used to send a stranger someone else's text or links.
 */
function sendConsultConfirmation_(email, name, topic, now) {
  const hello = safeGreetingName_(name);
  const when = Utilities.formatDate(now, 'UTC', "d MMMM yyyy 'at' HH:mm 'UTC'");
  const next = 'Romain will contact you shortly by email, at this address, to confirm the programme suits you and to propose a time. There is nothing to pay before then.';
  const safety = 'Romain will never ask for your recovery phrase or a password, and will never send you an unexpected message asking for payment.';
  const notYou = 'If you did not make this request, someone typed your address by mistake and you can ignore this email.';
  const legal = 'Education and practical guidance only. Nothing in this email or in the sessions is financial advice.';
  const text = [
    'Hello' + (hello ? ' ' + hello : '') + ',',
    '',
    'Thank you for your request for private Epic Cash consulting with Romain Daniellou. We have received it.',
    '',
    'What you asked for: ' + topic,
    'Received: ' + when,
    'Your message, if you wrote one, was received with it.',
    '',
    'WHAT HAPPENS NEXT',
    next,
    '',
    'FOR YOUR SAFETY',
    safety,
    '',
    notYou,
    '',
    'Epic Cash Consulting',
    'https://consult.epiccashnetwork.com',
    '',
    legal
  ].join('\n');
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  const html =
    '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px">' +
    '<h2 style="margin:0 0 8px">We received your consulting request</h2>' +
    '<p>Hello' + (hello ? ' ' + esc(hello) : '') + ',</p>' +
    '<p>Thank you for your request for private Epic Cash consulting with Romain Daniellou. We have received it.</p>' +
    '<p><b>What you asked for:</b> ' + esc(topic) + '<br><b>Received:</b> ' + when + '<br>Your message, if you wrote one, was received with it.</p>' +
    '<h3 style="margin:20px 0 6px">What happens next</h3><p>' + next + '</p>' +
    '<h3 style="margin:20px 0 6px">For your safety</h3><p>' + safety + '</p>' +
    '<p style="font-size:13px;color:#666">' + notYou + '<br>' +
    'Epic Cash Consulting &middot; <a href="https://consult.epiccashnetwork.com" style="color:#c98a3e">consult.epiccashnetwork.com</a><br>' + legal + '</p>' +
    '</div>';
  const subject = 'We received your consulting request';
  const from = sendFrom_();
  // No fallback to the Google account's own address: a visitor must only ever see the Epic Cash address.
  if (!from) throw new Error(CONFIG.SEND_FROM + ' is not a "Send mail as" address of this account, so the confirmation was not sent');
  GmailApp.sendEmail(email, subject, text, { from: from, htmlBody: html, name: 'Epic Cash Consulting' });
}

/** 2 -> "2nd", 3 -> "3rd", 4 -> "4th", 11 -> "11th", 22 -> "22nd". */
function ordinal_(n) {
  const tens = n % 100, units = n % 10;
  if (tens >= 11 && tens <= 13) return n + 'th';
  return n + (units === 1 ? 'st' : units === 2 ? 'nd' : units === 3 ? 'rd' : 'th');
}

/** Saves a consulting request in its own tab and emails a plain-text notice. The reply always carries kind: 'consult'. */
function handleConsult_(body) {
  const email = String(body.email || '').trim().toLowerCase();
  if (!isValidEmail_(email)) return { ok: false, kind: 'consult', error: 'email' };
  const name = cleanText_(body.name, 80).replace(/[\r\n]+/g, ' ');
  if (name.replace(/'/g, '').length < 2) return { ok: false, kind: 'consult', error: 'name' };
  const topic = CONSULT_TOPICS[body.topic] || CONSULT_TOPICS.unsure; // only the three known choices are ever stored
  const message = cleanText_(body.message, 1500);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const now = new Date();
    const props = PropertiesService.getScriptProperties();
    const dayKey = 'consult_' + Utilities.formatDate(now, 'UTC', 'yyyyMMdd');
    const today = Number(props.getProperty(dayKey) || 0);
    if (today >= CONFIG.CONSULT_DAILY_HARD_CAP) return { ok: false, kind: 'consult', error: 'busy' };
    const overLimit = today >= CONFIG.CONSULT_DAILY_CAP; // still saved, so no real visitor is lost, but no more emails today

    // Requests go to their own Google Sheet, kept apart from the webinar subscribers.
    // If that sheet cannot be opened (deleted, or access removed), they are saved in this sheet instead, so none is lost.
    let book = null, fellBack = false;
    if (CONFIG.CONSULT_BOOK_ID) {
      try { book = SpreadsheetApp.openById(CONFIG.CONSULT_BOOK_ID); } catch (err) { console.error(err); fellBack = true; }
    }
    if (!book) book = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = book.getSheetByName(CONFIG.CONSULT_SHEET);
    if (!sheet) {
      const first = book.getSheets()[0];
      // a brand-new Google Sheet has one empty tab: use it rather than leaving it empty beside the real one
      if (book.getSheets().length === 1 && first.getLastRow() === 0) { sheet = first; sheet.setName(CONFIG.CONSULT_SHEET); }
      else sheet = book.insertSheet(CONFIG.CONSULT_SHEET);
      sheet.appendRow(['Received', 'Name', 'Email', 'Wants', 'Message', 'Status', 'Confirmation email']);
      sheet.setFrozenRows(1);
    }
    if (!sheet.getRange(1, 7).getValue()) sheet.getRange(1, 7).setValue('Confirmation email'); // a sheet made before this column existed
    // Has this email address written before? Nothing is removed or merged: a repeat is saved like any other and flagged in Status.
    let earlier = 0, confirmedRecently = false;
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const rows = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
      for (let i = 0; i < rows.length; i++) {
        if (String(rows[i][2]).trim().toLowerCase() !== email) continue;
        earlier++;
        const sent = rows[i][6]; // a date in the last column = a confirmation email went to this address at that moment
        if (Object.prototype.toString.call(sent) === '[object Date]' && now.getTime() - sent.getTime() < CONFIG.CONSULT_CONFIRM_HOURS * 3600000) confirmedRecently = true;
      }
    }
    let status = 'new';
    if (earlier) status += ' (' + ordinal_(earlier + 1) + ' request from this email)';
    if (fellBack) status += ' (saved in the subscribers sheet: the consulting sheet could not be opened)';
    if (overLimit) status += ' (saved without emails: daily limit reached)';
    sheet.appendRow([now, name, email, topic, message, status, '']);
    const rowNo = sheet.getLastRow();
    props.setProperty(dayKey, String(today + 1));

    if (overLimit) {
      sheet.getRange(rowNo, 7).setValue('not sent: daily limit reached');
      // One warning email, on the first request over the limit, so the team knows to look at the sheet.
      if (today === CONFIG.CONSULT_DAILY_CAP) {
        try {
          const warnFrom = sendFrom_();
          if (warnFrom) GmailApp.sendEmail(CONFIG.CONSULT_NOTIFY || warnFrom, 'Consulting requests: daily email limit reached',
            'More than ' + CONFIG.CONSULT_DAILY_CAP + ' consulting requests have arrived today.\n\n' +
            'Further requests today are still saved in the Google Sheet "' + book.getName() + '", but without an alert email to you and without a confirmation email to the visitor. Please check the sheet.\n\n' +
            'If these are not real requests, the form may be under attack. Emails start again tomorrow (the day changes at midnight UTC).',
            { from: warnFrom, name: 'Epic Cash Consulting' });
        } catch (err) { console.error(err); }
      }
      return { ok: true, kind: 'consult', confirmed: false };
    }

    // Plain text only, so nothing the visitor typed can be shown as a link or a picture in the email.
    const text = [
      'New consulting request from consult.epiccashnetwork.com',
      '',
      'Name:   ' + name,
      'Email:  ' + email,
      'Wants:  ' + topic + (earlier ? '\nNote:   this is the ' + ordinal_(earlier + 1) + ' request from this email address' : ''),
      '',
      'Message:',
      message || '(none)',
      '',
      'Reply to this email to answer ' + name + ' directly.',
      'Saved in the Google Sheet "' + book.getName() + '", tab "' + CONFIG.CONSULT_SHEET + '".'
    ].join('\n');
    try {
      const alertFrom = sendFrom_();
      if (!alertFrom) throw new Error(CONFIG.SEND_FROM + ' is not a "Send mail as" address of this account, so the alert was not sent');
      // Sent with GmailApp from the Epic Cash address: sent this way it arrives in the inbox even when it is addressed to that same address.
      GmailApp.sendEmail(CONFIG.CONSULT_NOTIFY || alertFrom, 'New consulting request: ' + name, text, { from: alertFrom, replyTo: email, name: 'Epic Cash Consulting' });
    } catch (err) {
      console.error(err); // the request is already saved in the sheet, so it is not lost if the email fails
      sheet.getRange(rowNo, 6).setValue(status + ' (notice email failed)');
    }

    // Confirmation to the visitor, from the Epic Cash address. At most one per address in CONSULT_CONFIRM_HOURS, so the
    // form cannot be used to fill a stranger's inbox. The request itself is always saved and always alerts us.
    let confirmed = false, note = '';
    if (confirmedRecently) note = 'not sent: one already went to this address in the last ' + CONFIG.CONSULT_CONFIRM_HOURS + ' hours';
    else {
      try { sendConsultConfirmation_(email, name, topic, now); confirmed = true; }
      catch (err) { console.error(err); note = 'not sent: the email failed'; }
    }
    sheet.getRange(rowNo, 7).setValue(confirmed ? now : note);
    return { ok: true, kind: 'consult', confirmed: confirmed };
  } finally {
    lock.releaseLock();
  }
}

/** Strict on purpose: must start with a letter or digit, so a sheet cell can never be read as a formula. */
function isValidEmail_(email) {
  return email.length <= 254 && /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email);
}

function getSheet_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(CONFIG.SHEET_NAME);
    sheet.appendRow(['Email', 'First signed up', 'Invite last sent', 'Status']);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** First Tuesday of a month at the start hour, New York time, as an exact moment (handles summer/winter clocks). */
function sessionFor_(year, month) {
  const first = new Date(Date.UTC(year, month, 1));
  const y = first.getUTCFullYear(), m = first.getUTCMonth();
  const day = 1 + ((2 - first.getUTCDay() + 7) % 7);
  let t = Date.UTC(y, m, day, START_HOUR + 5, 0, 0);
  const hour = Number(Utilities.formatDate(new Date(t), TZ, 'H'));
  t -= (hour - START_HOUR) * 3600000;
  return { start: new Date(t), end: new Date(t + CONFIG.DURATION_MIN * 60000), y: y, m: m, day: day };
}

/** The next sessions that have not finished yet. */
function upcoming_(now, count) {
  const out = [];
  for (let i = 0; out.length < count && i < count + 3; i++) {
    const s = sessionFor_(now.getUTCFullYear(), now.getUTCMonth() + i);
    if (s.end.getTime() > now.getTime()) out.push(s);
  }
  return out;
}

function pad_(n) { return (n < 10 ? '0' : '') + n; }
function utcStamp_(d) { return Utilities.formatDate(d, 'UTC', "yyyyMMdd'T'HHmmss'Z'"); }
function icsText_(t) { return String(t).replace(/([,;\\])/g, '\\$1'); }

function joinLine_() {
  if (CONFIG.JOIN_URL) return 'Join link: ' + CONFIG.JOIN_URL;
  if (CONFIG.PAGE_URL) return 'The join link is on the webinar page: ' + CONFIG.PAGE_URL;
  return 'The join link is published on the webinar page before each session.';
}

/** The calendar file: one entry repeating on the first Tuesday of each month, 12 times. */
function buildIcs_(next, now) {
  const rule = 'RRULE:FREQ=MONTHLY;BYDAY=1TU;COUNT=' + CONFIG.SESSIONS;
  const local = function (h, min) { return '' + next.y + pad_(next.m + 1) + pad_(next.day) + 'T' + pad_(h) + pad_(min) + '00'; };
  const endH = START_HOUR + Math.floor(CONFIG.DURATION_MIN / 60), endM = CONFIG.DURATION_MIN % 60;
  const desc = 'One-hour monthly live update on Epic Cash, hosted by ' + HOSTS +
    ': development, network and mining, ecosystem, live Q&A. ' + joinLine_();
  // Each channel on its own line. "\n" written out is how a calendar file marks a new line.
  const descIcs = [desc, '', 'Watch live on:'].concat(channelLines_()).map(icsText_).join('\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Epic Cash Monthly Webinar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE', 'TZID:' + TZ,
    'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST', 'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:epic-cash-monthly-update@webinar',
    'SEQUENCE:2', // version of the invite: raised when it changes (time moved to 10:00 AM, channel links added), so calendars that already hold it update it
    'DTSTAMP:' + utcStamp_(now),
    'DTSTART;TZID=' + TZ + ':' + local(START_HOUR, 0),
    'DTEND;TZID=' + TZ + ':' + local(endH, endM),
    rule,
    'SUMMARY:' + icsText_(TITLE),
    'DESCRIPTION:' + descIcs,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText_(TITLE), 'TRIGGER:-PT30M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');
}

function googleCalendarLink_(next) {
  const desc = 'One-hour monthly live update on Epic Cash, hosted by ' + HOSTS + '. ' + joinLine_() +
    '\n\nWatch live on:\n' + channelLines_().join('\n');
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    '&text=' + encodeURIComponent(TITLE) +
    '&dates=' + utcStamp_(next.start) + '/' + utcStamp_(next.end) +
    '&ctz=' + encodeURIComponent(TZ) +
    '&recur=' + encodeURIComponent('RRULE:FREQ=MONTHLY;BYDAY=1TU;COUNT=' + CONFIG.SESSIONS) +
    '&details=' + encodeURIComponent(desc);
}

/** Builds and sends the invite email. Nothing typed by the visitor goes into it except their address as the recipient. */
function sendInvite_(email, now) {
  const sessions = upcoming_(now, 3);
  const next = sessions[0];
  const when = function (s) { return Utilities.formatDate(s.start, TZ, "EEEE, MMMM d, yyyy 'at' h:mm a z"); };
  const dates = sessions.map(when);
  const gcal = googleCalendarLink_(next);
  const unsub = 'To stop these emails, reply with the word "unsubscribe".';

  const text = [
    'You are subscribed to the ' + TITLE + '.',
    '',
    'Next session: ' + dates[0] + ' (New York time), 1 hour.',
    'Hosted by ' + HOSTS + '.',
    '',
    'ADD IT TO YOUR CALENDAR',
    'Open the attached file "epic-cash-monthly-webinar.ics". It adds the next ' + CONFIG.SESSIONS +
      ' monthly sessions to Outlook, Apple Calendar, Yahoo Calendar or any other calendar, in your own time zone.',
    'Google Calendar: ' + gcal,
    '',
    'Coming up:',
    dates.map(function (d) { return '- ' + d; }).join('\n'),
    '',
    joinLine_(),
    '',
    'WATCH LIVE ON',
    channelLines_().join('\n'),
    '',
    'For information only. Nothing in the sessions is financial advice.',
    unsub
  ].join('\n');

  const link = function (url, label) { return '<a href="' + url + '" style="color:#c98a3e">' + label + '</a>'; };
  const html =
    '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px">' +
    '<h2 style="margin:0 0 8px">You are subscribed to the ' + TITLE + '</h2>' +
    '<p><b>Next session:</b> ' + dates[0] + ' (New York time), 1 hour.<br>Hosted by ' + HOSTS + '.</p>' +
    '<h3 style="margin:20px 0 6px">Add it to your calendar</h3>' +
    '<p>Open the attached file <b>epic-cash-monthly-webinar.ics</b>. It adds the next ' + CONFIG.SESSIONS +
      ' monthly sessions to Outlook, Apple Calendar, Yahoo Calendar or any other calendar, in your own time zone.</p>' +
    '<p><a href="' + gcal + '" style="display:inline-block;background:#e4bc38;color:#120d02;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:999px">Add to Google Calendar</a></p>' +
    '<h3 style="margin:20px 0 6px">Coming up</h3><ul style="padding-left:20px;margin:0">' +
    dates.map(function (d) { return '<li>' + d + '</li>'; }).join('') + '</ul>' +
    '<p>' + (CONFIG.JOIN_URL ? 'Join link: ' + link(CONFIG.JOIN_URL, CONFIG.JOIN_URL)
            : CONFIG.PAGE_URL ? 'The join link is on ' + link(CONFIG.PAGE_URL, 'the webinar page') + '.'
            : 'The join link is published on the webinar page before each session.') + '</p>' +
    '<h3 style="margin:20px 0 6px">Watch live on</h3><ul style="padding-left:20px;margin:0">' +
    CHANNELS.map(function (c) { return '<li>' + c[0] + ': ' + link(c[1], c[1]) + '</li>'; }).join('') + '</ul>' +
    '<p style="font-size:13px;color:#666">For information only. Nothing in the sessions is financial advice.<br>' + unsub + '</p>' +
    '</div>';

  const options = {
    to: email,
    subject: 'Your invite: ' + TITLE + ' (next ' + CONFIG.SESSIONS + ' sessions)',
    body: text,
    htmlBody: html,
    name: CONFIG.SENDER_NAME,
    attachments: [Utilities.newBlob(buildIcs_(next, now), 'text/calendar', 'epic-cash-monthly-webinar.ics')]
  };
  if (CONFIG.REPLY_TO) options.replyTo = CONFIG.REPLY_TO;

  const from = sendFrom_();
  // No fallback to the Google account's own address: a subscriber must only ever see the Epic Cash address.
  if (!from) throw new Error(CONFIG.SEND_FROM + ' is not a "Send mail as" address of this account, so the invite was not sent');
  // GmailApp is the only Apps Script mail service that can send as another address.
  const gmailOptions = { from: from, htmlBody: options.htmlBody, name: options.name, attachments: options.attachments };
  if (options.replyTo) gmailOptions.replyTo = options.replyTo;
  GmailApp.sendEmail(options.to, options.subject, options.body, gmailOptions);
}

/** CONFIG.SEND_FROM if this Google account is allowed to send as it, otherwise '' (the email is then not sent). */
function sendFrom_() {
  const wanted = String(CONFIG.SEND_FROM || '').toLowerCase();
  if (!wanted) return '';
  const aliases = GmailApp.getAliases().map(function (a) { return a.toLowerCase(); });
  return aliases.indexOf(wanted) === -1 ? '' : wanted;
}

/**
 * Run this once by hand from the script editor (choose "testSendToMe", press Run).
 * It asks for permission the first time, then sends the invite to your own address so you can see it.
 */
function testSendToMe() {
  const me = Session.getActiveUser().getEmail();
  sendInvite_(me, new Date());
  console.log('Test invite sent to ' + me + ', from ' + (sendFrom_() || me + ' (' + CONFIG.SEND_FROM + ' is not a "Send mail as" address of this account yet)'));
}
