// Runs the CPU-heavy PDF work (batch / expiry detection and rewriting) on worker threads, so one designer
// generating a large sticker file does not freeze the app for everybody else.
const { Worker, isMainThread, parentPort } = require('worker_threads');
const os = require('os');

if (!isMainThread) {
  const { detect, replaceBatchExp, replaceOutlinedBatchExp } = require('./batchReplace');
  parentPort.on('message', async ({ id, op, bytes, values }) => {
    try {
      const buf = Buffer.from(bytes);
      const result = op === 'detect' ? await detect(buf) : values && values.template ? await replaceOutlinedBatchExp(buf, values, values.template) : await replaceBatchExp(buf, values);
      if (op === 'detect') parentPort.postMessage({ id, ok: true, result });
      else {
        const pdf = result.pdf;
        const ab = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength);
        parentPort.postMessage({ id, ok: true, result: { ...result, pdf: ab } }, [ab]);
      }
    } catch (e) {
      parentPort.postMessage({ id, ok: false, error: { message: e.message, code: e.code } });
    }
  });
} else {
  // Small pool: shared hosting gives few cores; keep at most 2 workers and queue the rest.
  const SIZE = Math.max(1, Math.min(2, (os.cpus() || []).length - 1 || 1));
  const workers = [];
  const queue = [];
  let seq = 0;
  const DISABLED = process.env.PDF_WORKERS === '0';

  function spawn() {
    const w = new Worker(__filename);
    w.busy = null;
    w.on('message', msg => {
      const job = w.busy;
      w.busy = null;
      w.unref();
      if (job && job.id === msg.id) {
        if (msg.ok) {
          const r = msg.result;
          if (r && r.pdf instanceof ArrayBuffer) r.pdf = Buffer.from(r.pdf);
          job.resolve(r);
        } else {
          const err = new Error(msg.error.message);
          err.code = msg.error.code;
          job.reject(err);
        }
      }
      next();
    });
    w.on('error', err => { const job = w.busy; w.busy = null; if (job) job.reject(err); });
    w.on('exit', () => { // replace a crashed worker
      const i = workers.indexOf(w);
      if (i >= 0) workers.splice(i, 1);
      if (w.busy) w.busy.reject(new Error('Proses PDF berhenti tiba-tiba. Silakan coba lagi.'));
      next();
    });
    w.unref();
    workers.push(w);
    return w;
  }
  function next() {
    if (!queue.length) return;
    let w = workers.find(x => !x.busy);
    if (!w && workers.length < SIZE) w = spawn();
    if (!w) return;
    const job = queue.shift();
    w.busy = job;
    w.ref(); // keep the process alive while a job runs
    const ab = job.bytes.buffer.slice(job.bytes.byteOffset, job.bytes.byteOffset + job.bytes.byteLength);
    w.postMessage({ id: job.id, op: job.op, bytes: ab, values: job.values }, [ab]);
  }
  function run(op, bytes, values) {
    if (DISABLED) { // fallback: same thread (used by tests that need deterministic in-process behaviour)
      const br = require('./batchReplace');
      return op === 'detect' ? br.detect(bytes) : values && values.template ? br.replaceOutlinedBatchExp(bytes, values, values.template) : br.replaceBatchExp(bytes, values);
    }
    return new Promise((resolve, reject) => {
      queue.push({ id: ++seq, op, bytes: Buffer.from(bytes), values, resolve, reject });
      next();
    });
  }
  module.exports = {
    detectAsync: bytes => run('detect', bytes),
    replaceAsync: (bytes, values) => run('replace', bytes, values),
  };
}
