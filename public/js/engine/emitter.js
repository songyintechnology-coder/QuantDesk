export class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= new Set()).add(fn); return () => this._h[ev].delete(fn); }
  emit(ev, data) { for (const fn of this._h[ev] || []) { try { fn(data); } catch (e) { console.error(e); } } for (const fn of this._h['*'] || []) { try { fn(ev, data); } catch (e) { console.error(e); } } }
}
