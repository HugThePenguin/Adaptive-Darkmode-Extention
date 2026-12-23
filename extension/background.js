importScripts('core.js');
const tabStates = new Map();
let actionIcons;
let updateQueue = Promise.resolve();
const actionTitles = { active: 'statusActive', native: 'statusNative', off: 'statusOff' };

async function loadActionIcons() {
  const { default_icon: paths } = chrome.runtime.getManifest().action;
  const response = await fetch(chrome.runtime.getURL(paths['64']));
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const active = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const native = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const off = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < active.data.length; i += 4) {
    const [red, green, blue] = active.data.subarray(i, i + 3);
    // Keep the original transparency in both variants.
    const gray = Math.round(.2126 * red + .7152 * green + .0722 * blue);
    off.data[i] = off.data[i + 1] = off.data[i + 2] = gray;
    native.data[i] = 255 - red;
    native.data[i + 1] = 255 - green;
    native.data[i + 2] = 255 - blue;
  }
  return { active, native, off };
}

async function updateAction(tabId, state) {
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  const title = `${chrome.i18n.getMessage('appName')} · ${chrome.i18n.getMessage(actionTitles[state])}`;
  chrome.action.setTitle({ tabId, title }).catch(() => {});
  actionIcons ??= loadActionIcons().catch(error => {
    actionIcons = undefined;
    throw error;
  });
  const icons = await actionIcons;
  if (tabStates.get(tabId) !== state) return;
  await chrome.action.setIcon({ tabId, imageData: { 64: icons[state] } });
}

function host(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}
async function read(hostname) {
  const { preferences = {} } = await chrome.storage.local.get('preferences');
  return ADCore.effective(preferences, hostname);
}
function updatePreferences(update) {
  // Serialize settings saves and keyboard toggles against the same storage.
  updateQueue = updateQueue.catch(() => {}).then(async () => {
    const saved = await chrome.storage.local.get('preferences');
    const preferences = ADCore.preferences(saved.preferences);
    update(preferences);
    await chrome.storage.local.set({ preferences });
  });
  return updateQueue;
}
chrome.commands.onCommand.addListener(command => {
  if (command !== 'toggle-dark-mode') return;
  updatePreferences(preferences => {
    preferences.global = { ...preferences.global, enabled: preferences.global.enabled === false };
  }).catch(error => console.warn('Could not toggle Adaptive Dark', error));
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === 'AD_CONTEXT') {
    const hostname = host(sender.tab?.url || sender.url);
    read(hostname).then(settings => reply({ hostname, settings, topNative: tabStates.get(sender.tab?.id) === 'native' })).catch(() => reply(null));
    return true;
  }
  if (message.type === 'AD_PATCH' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    updatePreferences(preferences => {
      if (message.scope === 'sites' && message.reset) preferences.sites = {};
      else if (message.scope === 'global') preferences.global = ADCore.settings({ ...preferences.global, ...message.patch });
      else if (typeof message.hostname === 'string' && message.hostname && message.hostname.length < 255) {
        preferences.sites ||= {};
        if (message.reset) delete preferences.sites[message.hostname];
        else {
          const defaults = ADCore.settings(preferences.global);
          const site = { ...preferences.sites[message.hostname] };
          const normalized = ADCore.settings({ ...defaults, ...site, ...message.patch });
          for (const key of Object.keys(message.patch || {})) {
            if (key === 'enabled' || !Object.hasOwn(defaults, key)) continue;
            if (normalized[key] === defaults[key]) delete site[key];
            else site[key] = normalized[key];
          }
          delete site.enabled;
          if (Object.keys(site).length) preferences.sites = { ...preferences.sites, [message.hostname]: site };
          else delete preferences.sites[message.hostname];
        }
      }
    }).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (message.type === 'AD_STATUS' && sender.frameId === 0 && sender.tab) {
    const id = sender.tab.id;
    const state = Object.hasOwn(actionTitles, message.state) ? message.state : 'off';
    const previous = tabStates.get(id);
    if (previous !== state) {
      tabStates.set(id, state);
      const native = state === 'native';
      if (previous === undefined || (previous === 'native') !== native) {
        chrome.tabs.sendMessage(id, { type: 'AD_TOP_NATIVE', native }).catch(() => {});
      }
      updateAction(id, state).catch(() => {});
    }
    reply({ ok: true });
  }
});
chrome.tabs.onRemoved.addListener(id => tabStates.delete(id));
chrome.tabs.onUpdated.addListener((id, changes) => { if (changes.status === 'loading') tabStates.delete(id); });
