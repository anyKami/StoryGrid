// Use textContent for all model- and user-authored text.
export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = 'sg-' + cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(text, action, cls = 'button') {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}
export function notice(message) {
  let box = document.querySelector('#sg-notice');
  if (!box) {
    box = el('div', 'notice');
    box.id = 'sg-notice';
    box.setAttribute('role', 'status');
    document.body.append(box);
  }
  (document.querySelector('#sg-board-modal[open]') ?? document.body).append(box);
  box.textContent = message;
  box.hidden = false;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => {
    box.hidden = true;
  }, 4500);
}
export function replyDetails(box, error, inspect) {
  if (!error?.rawReply) return;
  const details = el('details', 'reply-details');
  const summary = el('summary', null, '查看裁判回复（可能含剧透）');
  const copy = button('复制错误信息', async () => {
    try {
      await navigator.clipboard.writeText(error.message);
      copy.textContent = '错误信息已复制';
    } catch {
      copy.textContent = '无法复制，请手动选择';
    }
  });
  const preview = el('pre');
  details.addEventListener('toggle', () => {
    if (details.open) inspect?.();
    preview.textContent = details.open ? error.rawReply : '';
  });
  details.append(summary, copy, preview);
  box.append(details);
}
export function judgeError(error, signal) {
  if (signal?.aborted) return Promise.resolve('skip');
  return new Promise((resolve) => {
    const box = el('div', 'recovery');
    box.setAttribute('role', 'alert');
    const finish = (choice) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', skip);
      box.remove();
      resolve(choice);
    };
    const skip = () => finish('skip');
    const timer = setTimeout(skip, 12000);
    signal?.addEventListener('abort', skip, { once: true });
    const countdown = el('small', null, '12 秒后自动放行正文。');
    box.append(
      el('strong', null, '本轮裁判未完成'),
      el('span', null, error.message),
      countdown,
      button('重试', () => finish('retry')),
      button('跳过裁判，直接发送', () => finish('skip'), 'primary'),
    );
    replyDetails(box, error, () => {
      clearTimeout(timer);
      countdown.textContent = '已暂停自动放行，请重试或跳过。';
    });
    (document.querySelector('#sg-board-modal[open]') ?? document.body).append(box);
  });
}
export function confirmDialog({ title, message, confirmText = '确认', cancelText = '取消', signal }) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const box = el('div', 'recovery');
    box.setAttribute('role', 'alertdialog');
    const finish = (accepted) => {
      signal?.removeEventListener('abort', cancel);
      box.remove();
      resolve(accepted);
    };
    const cancel = () => finish(false);
    signal?.addEventListener('abort', cancel, { once: true });
    box.append(
      el('strong', null, title),
      el('span', null, message),
      button(confirmText, () => finish(true), 'primary'),
      button(cancelText, cancel),
    );
    (document.querySelector('#sg-board-modal[open]') ?? document.body).append(box);
  });
}
