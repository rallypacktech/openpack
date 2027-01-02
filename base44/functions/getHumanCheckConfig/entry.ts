import { humanCheckSiteKey } from '../../shared/humanCheck.ts';

// Hands the browser the public Turnstile site key the verification widget renders
// with. The site key is public by design; the matching secret never leaves the
// server and is only used to check the tokens the widget produces.
export default async function (_req: Request): Promise<Response> {
  try {
    return Response.json({ site_key: humanCheckSiteKey() });
  } catch (error) {
    console.error('getHumanCheckConfig error:', error);
    return Response.json({ site_key: '' });
  }
}