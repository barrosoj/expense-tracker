"""One-time setup: get a Google refresh token for the "drive" Edge Function.

Run on your own computer (Python 3, no extra packages):

    python scripts/google-drive-token.py CLIENT_ID CLIENT_SECRET

CLIENT_ID / CLIENT_SECRET: a Google Cloud OAuth client of type "Desktop app" (Drive API enabled).
The script opens Google's consent page in your browser, receives the answer on 127.0.0.1 only,
and then either stores the token with the Supabase CLI (`supabase secrets set`, if the CLI is
installed and this folder is linked to the project) or prints it once so you can paste it into
Supabase → Edge Functions → Secrets as GOOGLE_REFRESH_TOKEN. It never writes it to disk.
"""
import base64
import hashlib
import http.server
import json
import secrets
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
import webbrowser

SCOPE = "https://www.googleapis.com/auth/drive"


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    client_id, client_secret = sys.argv[1], sys.argv[2]
    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    result = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            if q.get("state", [""])[0] != state:
                self.send_error(400, "state mismatch")
                return
            result["code"] = q.get("code", [""])[0]
            result["error"] = q.get("error", [""])[0]
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write("Pronto. Podes fechar esta janela e voltar ao terminal.".encode())

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    redirect_uri = "http://127.0.0.1:%d/" % server.server_port
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    })
    print("A abrir o navegador para autorizar o Google Drive...\nSe não abrir, visita:\n" + url + "\n")
    webbrowser.open(url)
    while "code" not in result:
        server.handle_request()
    if result.get("error") or not result.get("code"):
        sys.exit("Autorização recusada: %s" % (result.get("error") or "sem código"))

    body = urllib.parse.urlencode({
        "code": result["code"],
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": verifier,
    }).encode()
    with urllib.request.urlopen(urllib.request.Request("https://oauth2.googleapis.com/token", data=body)) as r:
        tokens = json.load(r)
    refresh = tokens.get("refresh_token")
    if not refresh:
        sys.exit("O Google não devolveu um refresh token. Remove o acesso da app em "
                 "https://myaccount.google.com/permissions e corre o script outra vez.")

    if shutil.which("supabase") and input("Guardar com 'supabase secrets set'? [S/n] ").strip().lower() in ("", "s", "y"):
        done = subprocess.run(["supabase", "secrets", "set",
                               "GOOGLE_CLIENT_ID=" + client_id,
                               "GOOGLE_CLIENT_SECRET=" + client_secret,
                               "GOOGLE_REFRESH_TOKEN=" + refresh])
        if done.returncode == 0:
            print("Segredos guardados no Supabase.")
            return
        print("Não foi possível guardar com a CLI; copia o valor abaixo.")
    print("\nGOOGLE_REFRESH_TOKEN (guarda-o só nos Secrets do Supabase; não o partilhes):\n" + refresh)


if __name__ == "__main__":
    main()
