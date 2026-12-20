// api/payload.js
// Express route handler factory.
// Usage: app.get('/api/payload', createPayloadHandler(payloads));

function createPayloadHandler(db) {
  return (req, res) => {
    const id = req.query && req.query.id;
    const token = req.headers['x-token'];

    if (!id || !token) {
      return res.status(400).type('text/plain').send('missing id or token');
    }

    const record = db.get(id);
    if (!record) {
      return res.status(404).type('text/plain').send('not found');
    }

    if (Date.now() > record.expires) {
      db.delete(id);
      return res.status(410).type('text/plain').send('expired');
    }

    // Token check
    if (record.token !== token) {
      return res.status(403).type('text/plain').send('bad token');
    }

    // One-time: token ko null kar do
    record.token = null;
    db.set(id, record);

    res.type('text/plain').send(record.payload);
  };
}

module.exports = { createPayloadHandler };
