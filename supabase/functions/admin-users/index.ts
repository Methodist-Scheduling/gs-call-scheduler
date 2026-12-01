// Account management for admins: list, create (invite), update role/admin/active, make a one-time password link.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const ROLES = ['scheduler', 'chief', 'pd', 'resident'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const token = (req.headers.get('Authorization') || '').replace('Bearer ', '');
    const { data: who } = await admin.auth.getUser(token);
    if (!who?.user) return json({ error: 'Please sign in again.' }, 401);
    const { data: me } = await admin.from('profiles').select('*').eq('id', who.user.id).maybeSingle();
    if (!me?.active || !me?.is_admin || me?.practice_only) return json({ error: 'Only admins can manage accounts.' }, 403);
    const body = await req.json();
    const site = body.redirectTo || req.headers.get('origin') || Deno.env.get('SITE_URL') || '';
    // Setup links open a page with a "Set up my account" button; the one-time token is used only when the person clicks.
    // (Opening the raw Supabase link used the token right away, so link previews in Messages/Outlook burned it.)
    const setupLink = (hash: string, t: string) => `${site.replace(/\/$/, '')}/#setup=${encodeURIComponent(hash)}&t=${t}`;
    const log = (text: string) => admin.from('activity_log').insert({ user_id: me.id, text: `${me.display_name} (admin): ${text}` });

    if (body.action === 'list') {
      const { data: profiles } = await admin.from('profiles').select('*').order('display_name');
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const byId = Object.fromEntries((list?.users || []).map((u) => [u.id, u]));
      // "confirmed" = finished setup: has a password AND a username (a setup link signs people in before they pick either)
      const { data: ss } = await admin.rpc('setup_status'); const pw = Object.fromEntries((ss || []).map((r: any) => [r.id, r.has_password]));
      return json({ users: (profiles || []).map((p) => ({ ...p, email: byId[p.id]?.email, has_password: !!pw[p.id], confirmed: !!pw[p.id] && !!p.username })) });
    }

    if (body.action === 'create') {
      // username is optional: if blank, the person picks their own from the invite link
      const username = String(body.username || '').toLowerCase().trim() || null;
      if (username && !/^[a-z0-9._-]{3,32}$/.test(username)) return json({ error: 'Username: 3–32 lowercase letters, numbers, dot, dash or underscore.' }, 400);
      if (!ROLES.includes(body.role)) return json({ error: 'Pick a role.' }, 400);
      if (username) { const { data: taken } = await admin.from('profiles').select('id').eq('username', username).maybeSingle();
      if (taken) return json({ error: 'That username is taken.' }, 400); }
      // no email (e.g. a test account): use a placeholder address and hand back a link to copy; nothing is emailed
      const email = String(body.email || '').trim() || `user-${crypto.randomUUID().slice(0, 8)}@no-email.example.com`;
      if (!body.email && body.send_email) return json({ error: 'No email given: uncheck “Email them the setup link” and copy the link instead.' }, 400);
      let userId: string, link: string | null = null;
      if (body.send_email) {
        const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: site });
        if (error) return json({ error: error.message }, 400); userId = data.user.id;
      } else {
        const { data, error } = await admin.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: site } });
        if (error) return json({ error: error.message }, 400); userId = data.user.id; link = setupLink(data.properties.hashed_token, 'invite');
      }
      const { error: pe } = await admin.from('profiles').insert({ id: userId, username, display_name: String(body.display_name).trim(), role: body.role, is_admin: !!body.is_admin, practice_only: !!body.practice_only, roster_name: body.roster_name ? String(body.roster_name).trim() : null });
      if (pe) return json({ error: pe.message }, 400);
      await log(`added ${username || String(body.display_name).trim()} as ${body.role}${body.is_admin ? ' (admin)' : ''}`);
      return json({ ok: true, link });
    }

    if (body.action === 'update') {
      if (body.id === me.id && (body.role !== undefined || body.is_admin !== undefined || body.active !== undefined)) return json({ error: 'You can’t change your own role, admin or active status.' }, 400);
      const patch: Record<string, unknown> = {};
      if (body.roster_name !== undefined) patch.roster_name = body.roster_name ? String(body.roster_name).trim() : null;
      if (body.role !== undefined) { if (!ROLES.includes(body.role)) return json({ error: 'Bad role.' }, 400); patch.role = body.role; }
      if (body.is_admin !== undefined) patch.is_admin = !!body.is_admin;
      if (body.active !== undefined) patch.active = !!body.active;
      if (body.practice_only !== undefined) patch.practice_only = !!body.practice_only;
      if (body.display_name !== undefined) patch.display_name = String(body.display_name).trim();
      const { data: target } = await admin.from('profiles').select('username').eq('id', body.id).maybeSingle();
      const { error } = await admin.from('profiles').update(patch).eq('id', body.id);
      if (error) return json({ error: error.message }, 400);
      if (body.active !== undefined) await admin.auth.admin.updateUserById(body.id, { ban_duration: body.active ? 'none' : '876000h' });
      await log(`changed ${target?.username}: ${JSON.stringify(patch)}`);
      return json({ ok: true });
    }

    if (body.action === 'delete') {
      if (body.id === me.id) return json({ error: 'You can’t delete your own account.' }, 400);
      const { data: target } = await admin.from('profiles').select('username, display_name').eq('id', body.id).maybeSingle();
      const { error } = await admin.auth.admin.deleteUser(body.id); // profile row goes with it (on delete cascade)
      if (error) return json({ error: error.message }, 400);
      await log(`deleted the account of ${target?.display_name || target?.username || body.id}`);
      return json({ ok: true });
    }
    if (body.action === 'link') {
      const { data: u } = await admin.auth.admin.getUserById(body.id);
      if (!u?.user?.email) return json({ error: 'No email on that account.' }, 400);
      const type = 'recovery'; // works for anyone, set up or not (an invite link can't be re-made for an existing account); the app then asks for whatever's missing
      const { data, error } = await admin.auth.admin.generateLink({ type, email: u.user.email, options: { redirectTo: site } });
      if (error) return json({ error: error.message }, 400);
      const { data: pr } = await admin.from('profiles').select('username').eq('id', body.id).maybeSingle();
      const { data: ss } = await admin.rpc('setup_status'); const done = !!pr?.username && !!(ss || []).find((r: any) => r.id === body.id)?.has_password;
      return json({ link: setupLink(data.properties.hashed_token, 'recovery') + (done ? '' : '&new=1') });
    }
    return json({ error: 'Unknown action.' }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
