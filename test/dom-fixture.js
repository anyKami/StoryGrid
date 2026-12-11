// A small DOM double for event handlers, node identity and attachment checks.
export class Element extends EventTarget {
  children = [];
  dataset = {};
  style = { setProperty(name, value) { this[name] = value; } };
  classList = {
    add: (name) => {
      this.className += ' ' + name;
    },
    contains: (name) => (this.className ?? '').split(' ').includes(name),
  };
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
  }
  append(...nodes) {
    for (const n of nodes) {
      n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  remove() {
    if (this.parentNode) {
      const siblings = this.parentNode.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    }
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }
  get isConnected() {
    return this === document.body || !!this.parentNode?.isConnected;
  }
  setAttribute(k, v) {
    this[k] = v;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
  click() {
    this.dispatchEvent(new Event('click'));
  }
  focus() {
    document.activeElement = this;
  }
  setCustomValidity() {}
  reportValidity() {}
  checkValidity() {
    return true;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
}
export function installDOM(t) {
  const body = new Element('body');
  const find = (predicate) => [...body.descendants()].find(predicate);
  globalThis.document = {
    body,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: (s) =>
      s === '#sg-board-modal[open]'
        ? find((e) => e.id === 'sg-board-modal' && e.open)
        : find((e) => s.startsWith('#') ? e.id === s.slice(1) : e.className === s.slice(1)),
    querySelectorAll: (s) => [...body.descendants()].filter((e) => e.className === s.slice(1)),
  };
  t.after(() => {
    delete globalThis.document;
  });
  return { body, find };
}
