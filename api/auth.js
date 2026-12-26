// api/auth.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

function isPaidUser(user) {
  if (!user) return false;
  const plan = (user.plan || '').toLowerCase();
  const key = user.api_key || '';
  if (plan === 'admin' || key.startsWith('LXR-ADMIN-')) return true;
  if (['basic', 'premium', 'pro'].includes(plan)) return true;
  if (key.startsWith('LXR-BASIC-') || key.startsWith('LXR-PREMIUM-') || key.startsWith('LXR-PRO-')) return true;
  return false;
}

function planFromKey(k) {
  if (k.startsWith('LXR-PRO-')) return 'pro';
  if (k.startsWith('LXR-PREMIUM-')) return 'premium';
  if (k.startsWith('LXR-BASIC-')) return 'basic';
  return 'free';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    if (!url || !key) return res.status(500).json({ error: 'Supabase env missing' });
    const supabase = createClient(url, key);
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { action } = body;

    // ADMIN LOGIN
    if (action === 'admin_login') {
      const expected = process.env.ADMIN_PASSWORD || 'admin123';
      if (body.password !== expected) return res.status(401).json({ error: 'Wrong password' });
      return res.status(200).json({ success: true });
    }

    // LOGIN API KEY (Free users BLOCKED)
    if (action === 'login_apikey') {
      const api_key = (body.api_key || '').trim();
      if (!api_key) return res.status(400).json({ error: 'API key required' });
      const { data: user, error } = await supabase.from('users').select('*').eq('api_key', api_key).maybeSingle();
      if (error || !user) return res.status(401).json({ error: 'Invalid API Key' });
      if (!isPaidUser(user)) {
        return res.status(403).json({ error: 'Free plan discontinued. Please purchase a paid invite key to continue.' });
      }
      if (user.expires && new Date(user.expires) < new Date()) {
        return res.status(403).json({ error: 'Subscription expired. Please renew.' });
      }
      return res.status(200).json({ user });
    }

    // SIGNUP (Paid Invite Key REQUIRED)
    if (action === 'signup') {
      const email = (body.email || '').trim();
      const discord_id = (body.discord_id || '').trim();
      const paid_key = (body.paid_key || '').trim();

      if (!email || !discord_id) return res.status(400).json({ error: 'Email and Discord ID required' });
      if (!paid_key) return res.status(403).json({ error: 'Free plan disabled. Paid invite key required.' });

      // Check invite/paid key in invites table OR prefix validity
      let plan = planFromKey(paid_key);
      let inviteRow = null;

      const { data: inv } = await supabase.from('invites').select('*').eq('key', paid_key).eq('used', false).maybeSingle();
      if (inv) {
        inviteRow = inv;
        plan = (inv.plan || plan).toLowerCase();
        await supabase.from('invites').update({ used: true, used_by: email }).eq('id', inv.id);
      } else {
        // Fallback: allow LXR-BASIC-/PREMIUM-/PRO- prefix if no invites table row
        if (plan === 'free') {
          return res.status(403).json({ error: 'Invalid or used Paid Invite Key.' });
        }
      }

      const api_key = `LXR-${plan.toUpperCase()}-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
      const newUser = {
        email,
        discord_id,
        api_key,
        plan,
        usage: 0,
        expires: null,
        created_at: new Date().toISOString()
      };
      const { data: inserted, error: insErr } = await supabase.from('users').insert(newUser).select().single();
      if (insErr) return res.status(500).json({ error: insErr.message });

      return res.status(200).json({ user: inserted });
    }

    // ADMIN CREATE PAID KEY
    if (action === 'admin_create_key') {
      const { tier, api_key } = body;
      if (!api_key || !api_key.startsWith('LXR-ADMIN-')) return res.status(403).json({ error: 'Admin only' });
      const t = (tier || 'basic').toLowerCase();
      if (!['basic', 'premium', 'pro'].includes(t)) return res.status(400).json({ error: 'Invalid tier' });
      const newKey = `LXR-${t.toUpperCase()}-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
      const { error } = await supabase.from('invites').insert({ key: newKey, plan: t, used: false });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ key: newKey });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Server error' });
  }
}
