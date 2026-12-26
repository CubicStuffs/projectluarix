// api/create_script.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { obfuscate } from '../lib/obfuscator.js';

function isPaidUser(user) {
  if (!user) return false;
  const plan = (user.plan || '').toLowerCase();
  const key = user.api_key || '';
  if (plan === 'admin' || key.startsWith('LXR-ADMIN-')) return true;
  if (['basic', 'premium', 'pro'].includes(plan)) return true;
  if (key.startsWith('LXR-BASIC-') || key.startsWith('LXR-PREMIUM-') || key.startsWith('LXR-PRO-')) return true;
  return false;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) return res.status(500).json({ error: 'Supabase config missing' });

    const supabase = createClient(supabaseUrl, supabaseKey);
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { name, original_code, obfuscated_code, api_key, keyless, obf_version } = body;
    const rawCode = original_code || null;

    if (!name || (!rawCode && !obfuscated_code)) return res.status(400).json({ error: 'Name and original_code required' });
    if (!api_key) return res.status(401).json({ error: 'API key required' });

    // PAID USER CHECK ONLY
    const { data: user } = await supabase.from('users').select('*').eq('api_key', api_key).maybeSingle();
    if (!isPaidUser(user)) {
      return res.status(403).json({ error: 'Free plan discontinued. Paid subscription required.' });
    }
    if (user.expires && new Date(user.expires) < new Date()) {
      return res.status(403).json({ error: 'Subscription expired.' });
    }

    let finalCode = obfuscated_code || '';
    if (rawCode) {
      try {
        finalCode = obfuscate(rawCode, { maxSize: 210000000 });
      } catch (err) {
        return res.status(422).json({ error: 'Obfuscation failed: ' + err.message });
      }
    }
    if (!finalCode) return res.status(400).json({ error: 'No obfuscated code produced' });

    const id = crypto.randomBytes(16).toString('hex');
    const baseRecord = {
      id,
      api_key,
      name,
      keyless: !!keyless,
      is_disabled: false,
      obf_version: obf_version || 'v9.1',
      original_code: rawCode || ''
    };

    let inserted = null;
    let lastErr = null;
    for (const col of ['lua_code', 'obfuscated_code', 'code']) {
      const { data, error } = await supabase.from('scripts').insert({ ...baseRecord, [col]: finalCode }).select().single();
      if (!error && data) { inserted = data; break; }
      lastErr = error;
    }
    if (!inserted) return res.status(500).json({ error: 'DB insert failed: ' + (lastErr?.message || 'unknown') });

    return res.status(200).json({ success: true, id: inserted.id, size: finalCode.length });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}
