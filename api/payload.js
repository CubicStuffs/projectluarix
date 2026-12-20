// api/payload.js
export default function handler(req, res) {
  const { id } = req.query;
  const token = req.headers['x-token'];
  if (!id || !token) return res.status(400).type('text/plain').send('missing');

  const store = globalThis.__luarixPayloads;
  if (!store) return res.status(404).type('text/plain').send('not found');

  const record = store.get(id);
  if (!record) return res.status(404).type('text/plain').send('not found');
  if (Date.now() > record.expires) {
    store.delete(id);
    return res.status(410).type('text/plain').send('expired');
  }
  if (record.token !== token) return res.status(403).type('text/plain').send('bad token');

  record.token = null;
  store.set(id, record);

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.status(200).send(record.payload);
}
