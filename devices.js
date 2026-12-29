// Notifications on this device, and the list of devices that are signed in.
(function () {
  'use strict';
  const PUSH_API = 'https://admin.caffncode.com/api/push';
  const PUSH_ON = 'cn_push_on'; // holds the id of the person who turned notifications on in this browser
  const REMINDED = 'cn_push_reminded'; // the sign-in on this device that was told and said "Not now"
  const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIos = () => /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const isInstalled = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

  let ctx = null; // { sb, getToken, userId, app }
  let info = null; // what the push API says
  let thisDevice = ''; // the id of this sign-in in the list of devices
  let dialog = null;

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const button = (text, onclick) => el('button', { type: 'button', className: 'cd-btn', textContent: text, onclick });

  async function pushApi(method = 'GET', body) {
    const res = await fetch(PUSH_API, {
      method,
      headers: { Authorization: `Bearer ${await ctx.getToken()}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not reach CaffnCode. Please try again');
    return data;
  }

  async function rpc(name, args) {
    const { data, error } = await ctx.sb.rpc(name, args);
    if (error) throw new Error(error.message);
    return data;
  }

  // ── This device ──
  async function currentSubscription() {
    if (!canPush()) return null;
    const registration = await navigator.serviceWorker.getRegistration('/');
    return registration ? registration.pushManager.getSubscription() : null;
  }

  async function subscribe() {
    await navigator.serviceWorker.register('/sw.js');
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription()
      || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: info.publicKey });
    const { endpoint, keys } = subscription.toJSON();
    await rpc('turn_on_notifications', { p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth });
    localStorage.setItem(PUSH_ON, ctx.userId);
  }

  async function turnOn() {
    // Safari shows its question only when this is the first thing the click does
    const answer = await Notification.requestPermission();
    if (answer !== 'granted') return;
    info ||= await pushApi();
    await subscribe();
  }

  async function turnOff() {
    localStorage.removeItem(PUSH_ON);
    stopReminding(); // they chose this
    await (await currentSubscription())?.unsubscribe();
    await rpc('turn_off_notifications');
  }

  // ── Reminder above the mail ──
  // Notifications belong to a sign-in, so they can end without anyone noticing. "Not now" lasts until the next sign-in.
  function stopReminding() {
    try { localStorage.setItem(REMINDED, thisDevice); } catch {}
    document.getElementById('push-off').hidden = true;
  }

  function remind(device, isOn) {
    const bar = document.getElementById('push-off');
    thisDevice = device?.id || '';
    bar.hidden = true;
    if (!device || isOn || localStorage.getItem(REMINDED) === device.id) return;
    const needsHomeScreen = isIos() && !isInstalled();
    if (!needsHomeScreen && !canPush()) return; // nothing they can do here
    const text = el('p', { role: 'status', textContent: needsHomeScreen
      ? 'Notifications don’t work in this tab. Open CaffnCode Mail from your Home Screen to get them.'
      : 'Notifications are off on this device.' });
    const small = (label, onclick) => el('button', { type: 'button', className: 'btn-logout', textContent: label, onclick });
    const canAsk = !needsHomeScreen && Notification.permission !== 'denied';
    bar.replaceChildren(text,
      canAsk ? small('Turn on', async (event) => {
        const source = event.currentTarget;
        source.disabled = true;
        try {
          await turnOn();
          if (Notification.permission === 'granted') bar.hidden = true;
          else text.textContent = 'Notifications were not allowed on this device.';
        } catch (err) {
          text.textContent = `Could not turn notifications on: ${err.message}`;
        }
        source.disabled = false;
      }) : small('Show me how', () => open()),
      small('Not now', stopReminding));
    bar.hidden = false;
  }

  // ── Dialog ──
  function deviceName(agent) {
    const a = agent || '';
    const find = (list) => list.find(([pattern]) => pattern.test(a))?.[1];
    const kind = find([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh/, 'Mac'], [/Windows/, 'Windows PC'], [/Linux/, 'Linux computer']]);
    const browser = find([[/Edg/, 'Edge'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
    return [kind || 'Unknown device', browser].filter(Boolean).join(' · ');
  }

  const when = (date) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  // Runs an action from a button and shows what went wrong
  const doing = (action) => async (event) => {
    const source = event.currentTarget;
    source.disabled = true;
    say('');
    try {
      const message = await action();
      await draw();
      if (message) say(message);
    } catch (err) {
      say(err.message, true);
      source.disabled = false;
    }
  };

  function say(message, isError = false) {
    const line = dialog.querySelector('.cd-say');
    line.textContent = message;
    line.classList.toggle('cd-bad', isError);
  }

  function notificationPart(isOn) {
    const text = (t) => el('p', { textContent: t });
    if (isOn) {
      return [
        text('On for this device.'),
        el('div', { className: 'cd-row' },
          button('Send a test', doing(async () => { await pushApi('POST', { action: 'test' }); return 'Sent. It should appear within a few seconds.'; })),
          button('Turn off', doing(turnOff))),
      ];
    }
    if (isIos() && !isInstalled()) {
      return [
        text('An iPhone shows notifications only for sites on the Home Screen:'),
        el('ol', {}, ...['Open this page in Safari and tap Share.', 'Tap “Add to Home Screen”, then Add.', 'Open CaffnCode Mail from the Home Screen, sign in, and come back here.']
          .map((step) => el('li', { textContent: step }))),
      ];
    }
    if (!canPush()) return [text('This browser cannot show notifications. Safari, Chrome, Edge and Firefox can.')];
    if (Notification.permission === 'denied') {
      return [text('Notifications are blocked. Allow them for email.caffncode.com in your browser’s or phone’s notification settings, then open this again.')];
    }
    return [text('Get told about new mail and due tasks on this device, even when the webmail is closed.'),
      text('Notifications show who wrote and the subject, or the task’s title, and can appear on your locked screen. You can turn them off here at any time.'),
      button('Turn on', doing(turnOn))];
  }

  function larkPart() {
    if (!info) return [el('p', { textContent: 'Could not check the mail connection just now.' })];
    if (!info.mailbox) return [el('p', { textContent: 'No mailbox is assigned to your account.' })];
    const parts = [];
    if (info.connected) {
      parts.push(el('p', { textContent: `Connected. ${info.lastEventAt ? `Last new mail: ${when(info.lastEventAt)}.` : 'No new mail has come in since.'}` }));
    } else {
      parts.push(
        el('p', { textContent: `Lark does not report new mail for ${info.mailbox} yet. Sign in to Lark once to allow it.` }),
        el('a', { className: 'cd-btn', href: info.connectUrl, textContent: 'Connect Lark' }));
    }
    if (info.setup) {
      const value = (label, text) => el('li', {}, `${label} `, el('code', { textContent: text }));
      parts.push(el('details', {},
        el('summary', { textContent: 'One-time setup in Lark’s developer console' }),
        el('ol', {},
          value('Permissions & Scopes: add', 'mail:event'),
          value('Security Settings: add this redirect URL', info.setup.redirectUrl),
          value('Events & Callbacks, Encryption Strategy: set the Encrypt Key to', info.setup.encryptKey),
          value('Event Configuration: send events to', info.setup.eventsUrl),
          value('Add the event', 'mail.user_mailbox.event.message_received_v1'),
          el('li', { textContent: 'Create a version and publish it, then press Connect Lark here.' }))));
    }
    return parts;
  }

  function devicePart(devices) {
    return devices.map((d) => el('div', { className: 'cd-device' },
      el('div', {},
        el('strong', { textContent: deviceName(d.user_agent) }),
        el('small', { textContent: `${d.this_device ? 'This device' : `Last used ${when(d.last_used_at)}`}${d.notifications ? ' · notifications on' : ''}` })),
      d.this_device ? '' : button('Sign out', doing(async () => { await rpc('sign_out_device', { p_id: d.id }); return 'Signed out.'; }))));
  }

  async function draw() {
    const [push, devices] = await Promise.all([pushApi().catch(() => null), rpc('my_devices').catch(() => null)]);
    info = push;
    const here = devices?.find((d) => d.this_device);
    const isOn = !!here?.notifications && !!(await currentSubscription());
    if (devices) remind(here, isOn);
    const fill = (name, nodes) => dialog.querySelector(`[data-part="${name}"]`).replaceChildren(...nodes);
    fill('push', info ? notificationPart(isOn) : [el('p', { textContent: 'Could not load this just now. Close this window and try again.' })]);
    fill('lark', larkPart());
    fill('devices', devices ? devicePart(devices) : [el('p', { textContent: 'Could not load your devices just now.' })]);
  }

  const STYLE = `
    .cd-dialog{margin:auto;width:min(480px,calc(100vw - 24px));max-height:85vh;overflow:auto;background:var(--foam);color:var(--espresso);border:0;box-shadow:var(--raised),0 0 0 1px var(--espresso);padding:1.2rem;font-size:0.88rem;line-height:1.5}
    .cd-dialog::backdrop{background:rgba(44,26,14,0.5)}
    .cd-dialog h2{font-size:1.05rem;font-weight:900}
    .cd-dialog h3{font-size:0.78rem;color:var(--mocha);margin:1.1rem 0 .4rem;border-top:1.5px solid var(--latte);padding-top:.9rem}
    .cd-dialog p{margin-bottom:.6rem}
    .cd-dialog ol{padding-left:1.2rem}
    .cd-dialog li{margin-bottom:.4rem}
    .cd-dialog code{user-select:all;overflow-wrap:anywhere;background:var(--cream);padding:1px 4px}
    .cd-dialog details{margin-top:.8rem}
    .cd-dialog summary{cursor:pointer;margin-bottom:.5rem}
    .cd-head,.cd-device{display:flex;justify-content:space-between;align-items:center;gap:12px}
    .cd-device{padding:.45rem 0}
    .cd-device small{display:block;color:var(--mocha)}
    .cd-row{display:flex;gap:8px;flex-wrap:wrap}
    .cd-btn{display:inline-block;background:var(--foam);color:var(--espresso);border:0;box-shadow:var(--raised);padding:9px 14px;font:700 0.72rem 'Helvetica Neue',Helvetica,Arial,sans-serif;text-decoration:none;cursor:pointer;white-space:nowrap}
    .cd-btn:hover{background:var(--latte)}
    .cd-btn:active{box-shadow:var(--sunken)}
    .cd-btn:disabled{opacity:.5;cursor:default}
    .cd-dialog .cd-say{margin:.6rem 0 0;color:var(--green)}
    .cd-say:empty{display:none}
    .cd-dialog .cd-bad{color:var(--red)}
    @media(max-width:700px){.cd-btn{min-height:44px}}`;

  async function open(message = '') {
    if (!dialog) {
      const section = (name) => {
        const box = el('div', {}, 'Loading…');
        box.dataset.part = name;
        return box;
      };
      dialog = el('dialog', { className: 'cd-dialog', ariaLabel: 'Notifications and devices' },
        el('style', { textContent: STYLE }),
        el('div', { className: 'cd-head' }, el('h2', { textContent: 'Notifications and devices' }), button('Close', () => dialog.close())),
        el('p', { className: 'cd-say', role: 'status' }),
        el('h3', { textContent: 'Notifications' }), section('push'),
        el('h3', { textContent: 'New mail from Lark' }), section('lark'),
        el('h3', { textContent: 'Signed-in devices' }), section('devices'),
        el('h3', { textContent: 'Privacy' }),
        el('a', { href: 'https://caffncode.com/privacy/team', target: '_blank', rel: 'noopener', textContent: 'How we use your data', style: 'color:var(--mocha)' }));
      document.body.append(dialog);
    }
    if (!dialog.open) dialog.showModal();
    say(message, !!message && !message.startsWith('Lark is connected'));
    await draw();
  }

  // ── Called by the page ──
  async function start(context) {
    ctx = context;
    const query = new URLSearchParams(location.search);
    if (query.has('mail') || query.has('lark')) history.replaceState(null, '', location.pathname);
    if (query.get('mail')) ctx.app.open(query.get('mail'));
    const lark = query.get('lark');
    if (lark) open(lark === 'connected' ? 'Lark is connected.' : `Lark could not be connected: ${lark}`);

    // Signing in again makes a new session, so this browser's notifications have to move to it
    if (canPush() && Notification.permission === 'granted' && localStorage.getItem(PUSH_ON) === ctx.userId) {
      try {
        info = await pushApi();
        await subscribe();
      } catch (err) { console.warn('Could not renew notifications:', err.message); }
    }
    try {
      const device = (await rpc('my_devices'))?.find((d) => d.this_device);
      remind(device, !!device?.notifications && !!(await currentSubscription()));
    } catch (err) { console.warn('Could not check notifications:', err.message); }
  }

  // Before signing out, so that the next person on this browser gets none of this person's mail
  async function forget() {
    localStorage.removeItem(PUSH_ON);
    dialog?.close();
    try { await (await currentSubscription())?.unsubscribe(); } catch {}
    showCount(0);
  }

  function showCount(count) {
    navigator.setAppBadge?.(count).catch(() => {});
  }

  navigator.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type === 'new-mail') ctx?.app.checkMail();
    if (data?.type === 'open-mail') ctx?.app.open(data.id);
  });

  window.CaffnDevices = { start, open: () => open(), forget, showCount };
})();
