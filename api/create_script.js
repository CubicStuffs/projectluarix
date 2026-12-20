// api/create_script.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { obfuscate } from '../lib/obfuscator.js';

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

    if (!name || (!rawCode && !obfuscated_code)) {
      return res.status(400).json({ error: 'Name and original_code are required' });
    }
    if (!api_key) return res.status(401).json({ error: 'API key required' });

    // Check free plan limit
    const { data: user } = await supabase.from('users').select('*').eq('api_key', api_key).maybeSingle();
    if (user && (user.plan || 'free') === 'free') {
      let used = user.obfuscations_used || 0;
      let resetAt = user.obfuscation_reset_at ? new Date(user.obfuscation_reset_at) : new Date(0);
      const now = new Date();
      if (now > resetAt) {
        used = 0;
        resetAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        await supabase.from('users').update({ obfuscations_used: used, obfuscation_reset_at: resetAt.toISOString() }).eq('api_key', api_key);
      }
      if (used >= 20) return res.status(403).json({ error: 'Free limit reached (20/week)' });
      await supabase.from('users').update({ obfuscations_used: used + 1 }).eq('api_key', api_key);
    }

    // Always obfuscate on server if original_code is present
    let finalCode = obfuscated_code || '';
    if (rawCode) {
      try {
        finalCode = obfuscate(rawCode, { maxSize: 210_000_000 });
      } catch (err) {
        return res.status(422).json({ error: 'Obfuscation failed: ' + err.message });
      }
    }

    if (!finalCode) return res.status(400).json({ error: 'No obfuscated code provided' });

    const id = crypto.randomBytes(6).toString('hex');
    const record = {
      id,
      api_key,
      name,
      keyless: !!keyless,
      is_disabled: false,
      obf_version: obf_version || 'v9.0',
      original_code: rawCode || ''
    };

    // Try lua_code first, fallback to obfuscated_code if DB column differs
    let inserted = null;
    let lastErr = null;
    for (const col of ['lua_code', 'obfuscated_code']) {
      const { data, error } = await supabase.from('scripts').insert({ ...record, [col]: finalCode }).select().single();
      if (!error) { inserted = data; break; }
      lastErr = error;
    }

    if (!inserted) {
      return res.status(500).json({ error: 'DB insert failed: ' + (lastErr?.message || 'unknown') });
    }

    return res.status(200).json({ success: true, id: inserted.id });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}
