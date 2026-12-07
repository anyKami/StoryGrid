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
    box.append(
      el('strong', null, '本轮裁判未完成'),
      el('span', null, error.message),
      el('small', null, '12 秒后自动放行正文。'),
      button('重试', () => finish('retry')),
      button('跳过裁判，直接发送', () => finish('skip'), 'primary'),
    );
    (document.querySelector('#sg-board-modal[open]') ?? document.body).append(box);
  });
}
