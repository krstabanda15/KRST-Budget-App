import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const respond = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return respond(405, { error: 'Method not allowed' });
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.replace(/^Bearer\s+/i, '');
  const projectUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!token || !projectUrl || !anonKey || !serviceKey) return respond(401, { error: 'Sign in is required to delete this account.' });

  try {
    const body = await request.json();
    if (body?.confirmation !== 'DELETE') return respond(400, { error: 'Type DELETE to confirm account removal.' });
    const userClient = createClient(projectUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: userError } = await userClient.auth.getUser(token);
    if (userError || !user) return respond(401, { error: 'Your session expired. Sign in again before deleting the account.' });

    const admin = createClient(projectUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error: prepareError } = await admin.rpc('krst_prepare_account_deletion', { target_user: user.id });
    if (prepareError) throw prepareError;
    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
    if (deleteError) throw deleteError;
    return respond(200, { success: true });
  } catch (error) {
    return respond(500, { error: error instanceof Error ? error.message : 'Could not delete this account.' });
  }
});
