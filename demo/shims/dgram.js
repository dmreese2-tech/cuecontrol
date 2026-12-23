// Neo OSC listening needs a real network. In the demo the socket exists but never receives anything.
const EventEmitter = require('events');
class Socket extends EventEmitter { bind() { setTimeout(() => this.emit('listening'), 0); return this; } close(cb) { if (cb) setTimeout(cb, 0); } address() { return { port: 0 }; } unref() { return this; } ref() { return this; } }
module.exports = { createSocket: () => new Socket() };
