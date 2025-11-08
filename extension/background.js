console.log('Background service worker started');

setInterval(checkReminders, 60000);
async function checkReminders() {
  try {
    const records = await window.db.getPendingReminders();
    const now = Date.now();
    for (const r of records) {
      if (r.remainderTime && r.remainderTime <= now) {
        chrome.notifications.create(`reminder-${r.id}`, {
          type: 'basic', iconUrl: 'icons/icon48.png', title: 'Context Reminder',
          message: r.context || r.title || 'Check your saved context', priority: 2
        });
        await window.db.updateReminder(r.id, null);
      }
    }
  } catch (e) { console.error('Failed reminders:', e); }
}
chrome.notifications.onClicked.addListener(id => {
  if (!id.startsWith('reminder-')) return;
  const recordId = parseInt(id.split('-')[1]);
  chrome.windows.create({ url: chrome.runtime.getURL(`popup.html?record=${recordId}`), type: 'popup', width: 800, height: 600 });
});

const MISTRAL_API_KEY = 'VGcaKfOvWKU919LBJQVWrSnfymCJO8VZ';
const MISTRAL_API_URL = 'https://api.mistral.ai/v1/chat/completions';

async function generateSummaryWithMistral(text, title, url) {
  const t = text.length > 12000 ? text.slice(0, 12000) + '...' : text;
  const prompt = `Summarize:\nTitle:${title}\nURL:${url}\n\n${t}`;
  const r = await fetch(MISTRAL_API_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${MISTRAL_API_KEY}` },
    body: JSON.stringify({ model: 'mistral-tiny', messages: [{ role: 'user', content: prompt }], max_tokens: 500, temperature: 0.3 })
  });
  const d = await r.json();
  return d.choices?.[0]?.message?.content?.trim() || '';
}

async function analyzeImageWithMistral(base64) {
  const r = await fetch(MISTRAL_API_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${MISTRAL_API_KEY}` },
    body: JSON.stringify({
      model: 'pixtral-12b',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe this image in detail.' }, { type: 'image_url', image_url: base64 }] }],
      max_tokens: 300
    })
  });
  const d = await r.json();
  return d.choices?.[0]?.message?.content?.trim() || '';
}

chrome.commands.onCommand.addListener(cmd => {
  if (cmd !== 'take-screenshot') return;
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
    const tab = tabs[0];
    function doCapture(text, title) {
      chrome.windows.getCurrent({}, win => {
        chrome.tabs.captureVisibleTab(win.id, { format: 'png' }, dataUrl => {
          const obj = { screenshot: dataUrl, text, url: tab.url, title, summary: '' };
          chrome.storage.local.set({ current_capture: obj }, () => {
            chrome.windows.create({ url: chrome.runtime.getURL('capture.html'), type: 'popup', width: 700, height: 800 }, () => {
              if (text && text.length > 100)
                generateSummaryWithMistral(text, title, tab.url).then(s => {
                  chrome.storage.local.get(['current_capture'], r => {
                    const c = r.current_capture || {}; c.summary = s;
                    chrome.storage.local.set({ current_capture: c }, () => chrome.runtime.sendMessage({ type: 'summaryReady', summary: s }));
                  });
                }).catch(() => {});
            });
          });
        });
      });
    }
    chrome.tabs.sendMessage(tab.id, { type: 'getText' }, resp => {
      if (resp) doCapture(resp.text || '', resp.title || ''); else doCapture('', '');
    });
  });
});

chrome.runtime.onMessage.addListener((msg, snd, sendResponse) => {
  if (msg.type === 'generateSummary') {
    chrome.storage.local.get(['current_capture'], async r => {
      const c = r.current_capture || {}; if (!c.text) return sendResponse({ ok: false, error: 'no_text' });
      try {
        const s = await generateSummaryWithMistral(c.text, c.title, c.url);
        c.summary = s; chrome.storage.local.set({ current_capture: c }, () => {
          chrome.runtime.sendMessage({ type: 'summaryReady', summary: s }); sendResponse({ ok: true, summary: s });
        });
      } catch (e) { sendResponse({ ok: false, error: String(e) }); }
    }); return true;
  }

  if (msg.type === 'analyzeImage') {
    chrome.storage.local.get(['current_capture'], async r => {
      const c = r.current_capture || {}; if (!c.screenshot) return sendResponse({ ok: false, error: 'no_screenshot' });
      try {
        const desc = await analyzeImageWithMistral(c.screenshot);
        c.imageDescription = desc; chrome.storage.local.set({ current_capture: c }, () => {
          chrome.runtime.sendMessage({ type: 'imageAnalysisReady', description: desc }); sendResponse({ ok: true, description: desc });
        });
      } catch (e) { sendResponse({ ok: false, error: String(e) }); }
    }); return true;
  }
});

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('popup.html');
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find(t => t.url === url);
  if (existing) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url });
});
