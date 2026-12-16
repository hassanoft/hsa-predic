'use strict';
// Client Telegram Bot API minimal (fetch natif, long polling). Le jeton n'apparaît jamais dans les erreurs.

class TelegramError extends Error {
  constructor(message, code, retryAfter) { super(message); this.name = 'TelegramError'; this.code = code; this.retryAfter = retryAfter; }
}

class Telegram {
  constructor(token, { baseUrl = 'https://api.telegram.org', fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
    this.token = token; this.baseUrl = baseUrl; this.fetch = fetchImpl; this.timeoutMs = timeoutMs;
  }

  async call(method, params = {}, timeoutMs = this.timeoutMs) {
    let res; let data;
    try {
      res = await this.fetch(`${this.baseUrl}/bot${this.token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json();
    } catch (e) {
      throw new TelegramError(`Telegram injoignable (${method}) : ${e.name}`, 0);
    }
    if (!data.ok) throw new TelegramError(`${method} : ${data.description || 'erreur'}`, data.error_code, data.parameters?.retry_after);
    return data.result;
  }

  getUpdates(offset, timeoutSec = 25) {
    return this.call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] }, (timeoutSec + 10) * 1000);
  }

  sendMessage(chatId, text, rows) {
    const p = { chat_id: chatId, text, disable_web_page_preview: true };
    if (rows && rows.length) p.reply_markup = { inline_keyboard: rows };
    return this.call('sendMessage', p);
  }

  editMessageReplyMarkup(chatId, messageId, rows) {
    return this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: rows || [] } });
  }

  answerCallbackQuery(id, text, showAlert = false) {
    return this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text, show_alert: showAlert } : {}) });
  }

  setMyCommands(commands) { return this.call('setMyCommands', { commands }); }
  deleteWebhook() { return this.call('deleteWebhook', { drop_pending_updates: false }); }
}

module.exports = { Telegram, TelegramError };
