// Runs on Vercel just before the home page ("/") is served, and only for that address.
//
// Two sites share this project. On consult.epiccashnetwork.com the home page must be the consulting page
// (consult/index.html); everywhere else it is the webinar page (index.html). A "rewrite" in vercel.json cannot
// do this, because Vercel serves an existing file (index.html) before it looks at rewrites. This runs earlier.
//
// To remove: delete this file. The consulting page then remains reachable at /consult/ on every address.

export const config = { matcher: '/' };

export default function middleware(request) {
  const host = (request.headers.get('host') || '').toLowerCase();
  if (host === 'consult.epiccashnetwork.com') {
    // Serve the consulting page while the visitor's address bar keeps showing "/".
    return new Response(null, { headers: { 'x-middleware-rewrite': new URL('/consult/index.html', request.url).toString() } });
  }
  return new Response(null, { headers: { 'x-middleware-next': '1' } }); // any other address: carry on as normal
}
