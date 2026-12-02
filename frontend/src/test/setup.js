import '@testing-library/jest-dom'

// Polyfill ResizeObserver for Recharts ResponsiveContainer in jsdom
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    constructor(callback) {
      this._callback = callback
    }
    observe(target) {
      if (typeof this._callback === 'function') {
        this._callback([{ target, contentRect: { width: 800, height: 300 } }], this)
      }
    }
    unobserve() {}
    disconnect() {}
  }
}

// Polyfill scrollIntoView for CommandPalette keyboard navigation in jsdom
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function () {}
}
