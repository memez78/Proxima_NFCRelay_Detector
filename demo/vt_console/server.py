# Proxima console for VirtuThinko: a separate, stand-alone prototype dashboard (it does not touch the reader or the main demo).
# It only READS things that already exist in the project and shows them:
#   - the demo logs in data/demo_runs (taps, verdicts, reasons)
#   - the model files and their config in models/ (versions, limits, hashes)
# Everything else on the page is a labelled placeholder for something that is not built yet.
#
# Run it:   python demo/vt_console/server.py      then open http://127.0.0.1:5100
# The Android terminal app is inside the console (Terminal demo page). To use the real reader, start demo/proxima_pay/server.py first.
import os
import re
import sys
import time
import hmac
import getpass
import secrets
import smtplib
import threading
import csv
import glob
import json
import hashlib
import urllib.error
import urllib.request
from datetime import datetime
from collections import Counter
from email.message import EmailMessage
from flask import Flask, Response, jsonify, request, send_from_directory

console_folder = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.join(console_folder, "..", "..")
log_folder = os.path.join(project_root, "data", "demo_runs")
model_folder = os.path.join(project_root, "models")
app = Flask(__name__, static_folder=console_folder, static_url_path="/static")
# the logo of the original demo, read from its built page (nothing is copied into this folder)
demo_dist = os.path.join(project_root, "demo", "proxima_pay", "interface", "dist")
built_interface_folder = os.path.join(console_folder, "interface", "dist")
# the reader demo (demo/proxima_pay/server.py) is started on its own; the console only passes requests to it
reader_server_url = os.environ.get("READER_URL", "http://127.0.0.1:5000")
READER_PATHS = ("health", "ports", "connect", "connect_hop", "relay", "progress", "tap", "reset", "replay_list", "replay")   # reset only clears the demo card choice on the reader server

# the log of different days names the checks differently
CHECK_NAMES = {"pair_rf": "Pair-level random forest", "pair_rf_model": "Pair-level random forest",
               "window_rf": "Window-level random forest", "window_rf_model": "Window-level random forest",
               "jitter_rule": "Standard-deviation rule", "sd_rule": "Standard-deviation rule"}


console_port = os.environ.get("PORT", "5100")
allowed_hosts = (f"127.0.0.1:{console_port}", f"localhost:{console_port}")
allowed_asset_endings = (".js", ".css", ".woff", ".woff2", ".svg", ".png", ".map")


@app.before_request
def only_own_page():
    # Host check: stops a web page on another site from reaching this server by name (DNS rebinding)
    if request.host not in allowed_hosts:
        return "blocked: unknown host", 403
    # Origin check: a request sent by a page of another site carries that site's address, so it is refused
    origin = request.headers.get("Origin")
    if origin and origin.split("://", 1)[-1] not in allowed_hosts:
        return "blocked: request from another site", 403


# ---------------------------------------------------------------------------------------------------------------
# Sign-in, roles, users, organizations and alert email (added 2026-11-05).
# Everything private is kept OUTSIDE the project folder, in <your user folder>/.proxima_console/ :
#   users.json     accounts: email, name, role, organization and a scrypt hash of the password (the password itself is never stored)
#   orgs.json      the provider organization and the customer organizations
#   settings.json  alert email on or off, and who receives it
#   outbox.json    the last alert emails and whether each one was sent
#   security.log   sign-ins, failed sign-ins and every change to users, organizations and settings (one line each)
# The Gmail account and its app password are read from environment variables only, never from a file:
#   PROXIMA_SMTP_USER and PROXIMA_SMTP_PASSWORD
# The first administrator is made on the laptop itself:   python demo/vt_console/server.py add-admin
private_folder = os.path.join(os.path.expanduser("~"), ".proxima_console")
os.makedirs(private_folder, exist_ok=True)
store_lock = threading.RLock()   # the server answers several requests at once, so the files are read and written one at a time

ROLES = {"provider_admin": "MSP administrator", "provider_analyst": "Security analyst",
         "customer_admin": "Merchant administrator", "customer_viewer": "Merchant viewer"}
PROVIDER_ROLES = ("provider_admin", "provider_analyst")
CUSTOMER_ROLES = ("customer_admin", "customer_viewer")
PROVIDER_ORG = "VirtuThinko"
SAMPLE_CUSTOMERS = ["Sample Retail Co.", "Sample Hotels Co.", "Sample Pharmacy Co."]   # the same names as the sample data in interface/src/data.ts
SESSION_HOURS = 8
FAILED_LIMIT = 5
LOCK_MINUTES = 15
MIN_PASSWORD_LENGTH = 12
EMAIL_PATTERN = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,253}\.[A-Za-z]{2,}$")
sessions = {}        # session token -> email and expiry time. Kept in memory only, so restarting the server signs everyone out
failed_logins = {}   # email -> [failed tries, locked until]


def read_store(name, default):
    path = os.path.join(private_folder, name)
    with store_lock:
        if not os.path.exists(path):
            return default
        with open(path, encoding="utf-8") as store_file:
            return json.load(store_file)


def write_store(name, value):
    path = os.path.join(private_folder, name)
    with store_lock:
        with open(path + ".tmp", "w", encoding="utf-8") as store_file:
            json.dump(value, store_file, indent=1)
        os.replace(path + ".tmp", path)   # write a new file, then swap it in, so a crash never leaves half a file


def chain_hash(previous_hash, entry):
    # the fingerprint of one log line: the fingerprint of the line before it plus this line's own four fields
    own_fields = json.dumps({key: entry[key] for key in ("time", "who", "action", "detail")}, sort_keys=True)
    return hashlib.sha256((previous_hash + own_fields).encode()).hexdigest()


def last_chain_hash(log_path):
    # the fingerprint of the newest chained line, or "start" if the log has none yet
    if not os.path.exists(log_path):
        return "start"
    with open(log_path, encoding="utf-8") as log_file:
        lines = [line for line in log_file.read().split("\n") if line.strip()]
    for line in reversed(lines):
        try:
            return json.loads(line).get("hash", "start")
        except ValueError:
            return "start"
    return "start"


def security_event(action, who="", detail=""):
    # Every line carries the fingerprint (SHA-256) of the line before it. Changing or removing an old line breaks the chain from that line on.
    # This notices edits; it cannot notice that the newest lines were cut off unless you keep a copy of the latest fingerprint elsewhere.
    log_path = os.path.join(private_folder, "security.log")
    entry = {"time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "who": who, "action": action, "detail": detail}
    with store_lock:
        entry["prev"] = last_chain_hash(log_path)
        entry["hash"] = chain_hash(entry["prev"], entry)
        with open(log_path, "a", encoding="utf-8") as log_file:
            log_file.write(json.dumps(entry) + "\n")


def verify_security_log(log_path):
    # returns (ok, message). Lines written before the chain existed have no fingerprint and are counted but not checked.
    if not os.path.exists(log_path):
        return True, "No log file yet."
    unchained, chained, expected_previous = 0, 0, "start"
    with open(log_path, encoding="utf-8") as log_file:
        for number, line in enumerate(log_file, start=1):
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                return False, f"Line {number} is not readable: the log was changed here."
            if "hash" not in entry:
                if chained:
                    return False, f"Line {number} has no fingerprint after chained lines: the log was changed here."
                unchained += 1
                continue
            if entry.get("prev") != expected_previous:
                return False, f"Line {number} does not follow the line before it: a line was removed or changed above it."
            if entry["hash"] != chain_hash(entry["prev"], entry):
                return False, f"Line {number} was changed after it was written."
            expected_previous = entry["hash"]
            chained += 1
    return True, f"The chain is intact: {chained} chained lines ({unchained} older lines before the chain started are not covered). Latest fingerprint: {expected_previous}"


def hash_password(password):
    # scrypt is slow on purpose, and the random salt makes two equal passwords look different
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=64)
    return f"scrypt$16384$8$1${salt.hex()}${digest.hex()}"


def password_matches(password, stored_hash):
    _, n, r, p, salt_hex, digest_hex = stored_hash.split("$")
    test = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=int(n), r=int(r), p=int(p), dklen=64)
    return hmac.compare_digest(test.hex(), digest_hex)   # compares in constant time, so the timing gives nothing away


UNKNOWN_EMAIL_HASH = hash_password(secrets.token_hex(16))   # checked when the email is unknown, so a wrong email takes as long as a wrong password


def password_problem(password):
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"Use at least {MIN_PASSWORD_LENGTH} characters."
    if len(password) > 200:
        return "Use at most 200 characters."
    return None


def clean_text(value, longest):
    # no line breaks (they could change an email header) and no very long values
    return " ".join(str(value or "").split())[:longest]


def organizations():
    return read_store("orgs.json", [{"name": PROVIDER_ORG, "kind": "provider"}] + [{"name": name, "kind": "customer"} for name in SAMPLE_CUSTOMERS])


def public_user(user):
    return {"email": user["email"], "name": user["name"], "role": user["role"], "role_label": ROLES[user["role"]], "org": user["org"]}


def current_user():
    token = request.cookies.get("proxima_session", "")
    found = sessions.get(token)
    if not found or found["expires"] < time.time():
        return None
    return next((user for user in read_store("users.json", []) if user["email"] == found["email"]), None)


def json_body():
    body = request.get_json(silent=True)
    return body if isinstance(body, dict) else {}


# every data address needs a signed-in user; the detection and research addresses need a provider role
OPEN_PATHS = ("/api/auth/login", "/api/auth/me")
PROVIDER_ONLY_PATHS = ("/reader/", "/api/research/", "/api/models", "/api/summary", "/api/incidents", "/api/readers", "/api/alerts/incident")


@app.before_request
def signed_in_only():
    path = request.path
    if not (path.startswith("/api/") or path.startswith("/reader/")):
        return None   # the page itself, its scripts and the logo load without signing in, so the sign-in page can show
    if request.method == "POST" and not request.is_json:
        # a page on another site cannot send a JSON request here without the browser asking this server first
        return jsonify({"ok": False, "error": "Requests must be JSON."}), 415
    if path in OPEN_PATHS:
        return None
    user = current_user()
    if user is None:
        return jsonify({"ok": False, "error": "Please sign in."}), 401
    if path.startswith(PROVIDER_ONLY_PATHS) and user["role"] not in PROVIDER_ROLES:
        return jsonify({"ok": False, "error": "Your role cannot open this."}), 403
    return None


@app.route("/api/auth/me")
def auth_me():
    user = current_user()
    return jsonify({"user": public_user(user) if user else None})


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    body = json_body()
    email = clean_text(body.get("email"), 320).lower()
    password = str(body.get("password") or "")[:200]
    tries, locked_until = failed_logins.get(email, [0, 0])
    if locked_until > time.time():
        security_event("sign-in refused (locked)", email)
        return jsonify({"ok": False, "error": f"Too many wrong tries. Wait {LOCK_MINUTES} minutes and try again."}), 429
    user = next((user for user in read_store("users.json", []) if user["email"] == email), None)
    # the hash is always checked, even for an unknown email, and both mistakes get the same message
    matches = password_matches(password, user["password_hash"] if user else UNKNOWN_EMAIL_HASH)
    if not user or not matches:
        tries += 1
        failed_logins[email] = [tries, time.time() + LOCK_MINUTES * 60 if tries >= FAILED_LIMIT else 0]
        security_event("sign-in failed", email, f"try {tries}")
        return jsonify({"ok": False, "error": "Wrong email or password."}), 401
    failed_logins.pop(email, None)
    token = secrets.token_urlsafe(32)
    sessions[token] = {"email": email, "expires": time.time() + SESSION_HOURS * 3600}
    security_event("signed in", email)
    answer = jsonify({"ok": True, "user": public_user(user)})
    # HttpOnly: page scripts cannot read the cookie. SameSite=Strict: the browser never sends it with a request from another site.
    answer.set_cookie("proxima_session", token, max_age=SESSION_HOURS * 3600, httponly=True, samesite="Strict", path="/")
    return answer


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    user = current_user()
    sessions.pop(request.cookies.get("proxima_session", ""), None)
    if user:
        security_event("signed out", user["email"])
    answer = jsonify({"ok": True})
    answer.delete_cookie("proxima_session", path="/")
    return answer


@app.route("/api/auth/password", methods=["POST"])
def auth_change_password():
    user = current_user()
    body = json_body()
    if not password_matches(str(body.get("current") or ""), user["password_hash"]):
        security_event("password change refused (wrong current password)", user["email"])
        return jsonify({"ok": False, "error": "The current password is wrong."}), 400
    new_password = str(body.get("new") or "")
    problem = password_problem(new_password)
    if problem:
        return jsonify({"ok": False, "error": problem}), 400
    users = read_store("users.json", [])
    for stored in users:
        if stored["email"] == user["email"]:
            stored["password_hash"] = hash_password(new_password)
    write_store("users.json", users)
    # every other signed-in copy of this account is signed out
    my_token = request.cookies.get("proxima_session", "")
    for token in [token for token, found in sessions.items() if found["email"] == user["email"] and token != my_token]:
        sessions.pop(token, None)
    security_event("changed own password", user["email"])
    return jsonify({"ok": True})


def may_manage(actor, role, org):
    # provider administrators manage everyone; a customer administrator manages only customer users of the same organization
    if actor["role"] == "provider_admin":
        return True
    return actor["role"] == "customer_admin" and role in CUSTOMER_ROLES and org == actor["org"]


@app.route("/api/users")
def list_users():
    actor = current_user()
    if actor["role"] not in ("provider_admin", "customer_admin"):
        return jsonify({"ok": False, "error": "Your role cannot manage users."}), 403
    users = [public_user(user) for user in read_store("users.json", []) if may_manage(actor, user["role"], user["org"])]
    return jsonify({"users": users, "roles": ROLES})


@app.route("/api/users", methods=["POST"])
def add_user():
    actor = current_user()
    body = json_body()
    email = clean_text(body.get("email"), 320).lower()
    name = clean_text(body.get("name"), 80)
    role = str(body.get("role") or "")
    org = clean_text(body.get("org"), 60)
    password = str(body.get("password") or "")
    org_kind = next((found["kind"] for found in organizations() if found["name"] == org), None)
    if not EMAIL_PATTERN.match(email) or not name:
        return jsonify({"ok": False, "error": "Enter a name and a valid email."}), 400
    if role not in ROLES or org_kind is None or (role in PROVIDER_ROLES) != (org_kind == "provider"):
        return jsonify({"ok": False, "error": "Provider roles belong to VirtuThinko; customer roles belong to a customer."}), 400
    if not may_manage(actor, role, org):
        return jsonify({"ok": False, "error": "Your role cannot add this user."}), 403
    problem = password_problem(password)
    if problem:
        return jsonify({"ok": False, "error": problem}), 400
    users = read_store("users.json", [])
    if any(user["email"] == email for user in users):
        return jsonify({"ok": False, "error": "A user with this email already exists."}), 400
    users.append({"email": email, "name": name, "role": role, "org": org, "password_hash": hash_password(password)})
    write_store("users.json", users)
    security_event("added user", actor["email"], f"{email} as {ROLES[role]} of {org}")
    return jsonify({"ok": True})


@app.route("/api/users/remove", methods=["POST"])
def remove_user():
    actor = current_user()
    email = clean_text(json_body().get("email"), 320).lower()
    users = read_store("users.json", [])
    target = next((user for user in users if user["email"] == email), None)
    if target is None or not may_manage(actor, target["role"], target["org"]):
        return jsonify({"ok": False, "error": "You cannot remove this user."}), 403
    if email == actor["email"]:
        return jsonify({"ok": False, "error": "You cannot remove your own account."}), 400
    if target["role"] == "provider_admin" and sum(user["role"] == "provider_admin" for user in users) <= 1:
        return jsonify({"ok": False, "error": "There must always be one provider administrator."}), 400
    write_store("users.json", [user for user in users if user["email"] != email])
    for token in [token for token, found in sessions.items() if found["email"] == email]:
        sessions.pop(token, None)
    security_event("removed user", actor["email"], email)
    return jsonify({"ok": True})


@app.route("/api/users/password", methods=["POST"])
def reset_user_password():
    actor = current_user()
    body = json_body()
    email = clean_text(body.get("email"), 320).lower()
    password = str(body.get("password") or "")
    users = read_store("users.json", [])
    target = next((user for user in users if user["email"] == email), None)
    if target is None or not may_manage(actor, target["role"], target["org"]):
        return jsonify({"ok": False, "error": "You cannot change this user's password."}), 403
    problem = password_problem(password)
    if problem:
        return jsonify({"ok": False, "error": problem}), 400
    target["password_hash"] = hash_password(password)
    write_store("users.json", users)
    for token in [token for token, found in sessions.items() if found["email"] == email]:
        sessions.pop(token, None)
    security_event("set a new password for a user", actor["email"], email)
    return jsonify({"ok": True})


@app.route("/api/orgs")
def list_orgs():
    actor = current_user()
    users = read_store("users.json", [])
    found = [{**org, "users": sum(user["org"] == org["name"] for user in users)} for org in organizations()]
    if actor["role"] not in PROVIDER_ROLES:
        found = [org for org in found if org["name"] == actor["org"]]
    return jsonify({"orgs": found})


@app.route("/api/orgs", methods=["POST"])
def add_org():
    actor = current_user()
    if actor["role"] != "provider_admin":
        return jsonify({"ok": False, "error": "Only a provider administrator can add organizations."}), 403
    name = clean_text(json_body().get("name"), 60)
    orgs = organizations()
    if len(name) < 2:
        return jsonify({"ok": False, "error": "Enter a name of at least 2 characters."}), 400
    if any(org["name"].lower() == name.lower() for org in orgs):
        return jsonify({"ok": False, "error": "This organization already exists."}), 400
    write_store("orgs.json", orgs + [{"name": name, "kind": "customer"}])
    security_event("added organization", actor["email"], name)
    return jsonify({"ok": True})


# ---- alert email: a short message for each flagged tap, with no card or payment data
def saved_setting(name):
    # the value in this window first; on Windows also the value saved with setx (a terminal opened earlier does not see setx)
    value = os.environ.get(name, "")
    if not value and sys.platform == "win32":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
                value = winreg.QueryValueEx(key, name)[0]
        except OSError:
            value = ""
    return value


def recipient_list(text):
    return [address.strip().lower() for address in str(text or "").split(",") if address.strip()]


def recipients_valid(addresses):
    return 0 < len(addresses) <= 5 and all(EMAIL_PATTERN.match(address) for address in addresses)


def smtp_account():
    return saved_setting("PROXIMA_SMTP_USER"), saved_setting("PROXIMA_SMTP_PASSWORD").replace(" ", "")


def send_email(to, subject, body, must_be_on=True):
    settings = read_store("settings.json", {"enabled": False, "to": ""})
    sender, app_password = smtp_account()
    entry = {"time": datetime.now().strftime("%Y-%m-%d %H:%M"), "to": to, "subject": subject, "body": body, "status": ""}
    if must_be_on and not settings.get("enabled"):
        entry["status"] = "not sent: alert email is off"
    elif not sender or not app_password:
        entry["status"] = "not sent: the Gmail account is not set on this laptop"
    elif not recipients_valid(recipient_list(to)):
        entry["status"] = "not sent: no valid recipient"
    else:
        message = EmailMessage()
        message["From"], message["To"], message["Subject"] = sender, ", ".join(recipient_list(to)), subject
        # marked as high priority; Outlook and most mail apps show this, Gmail mostly decides importance by itself
        message["Importance"], message["X-Priority"], message["Priority"] = "High", "1 (Highest)", "urgent"
        message.set_content(body)
        try:
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=15) as smtp:   # an encrypted connection to Gmail's outgoing mail server
                smtp.login(sender, app_password)
                smtp.send_message(message)
            entry["status"] = "sent"
        except smtplib.SMTPAuthenticationError:
            entry["status"] = "not sent: Gmail refused the app password"
        except Exception as error:
            entry["status"] = f"not sent: {type(error).__name__} (is the laptop online?)"
    write_store("outbox.json", ([entry] + read_store("outbox.json", []))[:50])
    return entry


def alert_text(incident_id, verdict, terminal, customer, site, when, action):
    # for the MSP's team: which terminal and which shop come first. The incident and time make every subject different,
    # so Gmail shows each alert as its own email instead of stacking them in one thread
    where = " / ".join(part for part in (customer, site) if part)
    subject = f"[Proxima] {terminal}{f' ({where})' if where else ''}: {verdict} · {incident_id} · {when}"
    body = "\n".join([
        f"Proxima alert for {terminal}", "",
        f"Terminal: {terminal}", f"Merchant: {customer or '-'}", f"Site: {site or '-'}",
        f"Verdict: {verdict}", f"Incident: {incident_id}",
        f"Time: {when}", f"Advice: {action}", "A signal, not proof. Proxima did not stop or approve the payment.", "",
        "Open the Proxima console for the details.",
        "This email contains no card number, card name, amount or payment reference.",
    ])
    return subject, body


def send_alert_in_background(incident_id, verdict, terminal, customer, site, when, action):
    # sent after the verdict, on its own thread, so a slow or failed email never delays a tap
    settings = read_store("settings.json", {"enabled": False, "to": ""})
    subject, body = alert_text(incident_id, verdict, terminal, customer, site, when, action)
    threading.Thread(target=send_email, args=(settings.get("to", ""), subject, body), daemon=True).start()


@app.route("/api/alerts/incident", methods=["POST"])
def alert_for_incident():
    body = json_body()
    verdict = clean_text(body.get("verdict"), 30)
    if verdict not in ("Suspected relay", "Verify PIN"):
        return jsonify({"ok": False, "error": "Only Suspected relay and Verify PIN send an alert."}), 400
    send_alert_in_background(clean_text(body.get("id"), 20), verdict, clean_text(body.get("terminal"), 20), clean_text(body.get("customer"), 60), clean_text(body.get("site"), 40),
                             clean_text(body.get("time"), 30), clean_text(body.get("action"), 80))
    return jsonify({"ok": True})


@app.route("/api/settings")
def get_settings():
    actor = current_user()
    if actor["role"] != "provider_admin":
        return jsonify({"ok": False, "error": "Only a provider administrator can open these settings."}), 403
    sender, app_password = smtp_account()
    events = []
    log_path = os.path.join(private_folder, "security.log")
    if os.path.exists(log_path):
        with store_lock, open(log_path, encoding="utf-8") as log_file:
            events = [json.loads(line) for line in log_file.readlines()[-40:]][::-1]
    return jsonify({"alerts": read_store("settings.json", {"enabled": False, "to": ""}), "sender": sender, "sender_ready": bool(sender and app_password),
                    "outbox": read_store("outbox.json", [])[:20], "events": events, "private_folder": private_folder})


@app.route("/api/settings", methods=["POST"])
def save_settings():
    actor = current_user()
    if actor["role"] != "provider_admin":
        return jsonify({"ok": False, "error": "Only a provider administrator can change these settings."}), 403
    body = json_body()
    enabled = bool(body.get("enabled"))
    to = ", ".join(recipient_list(clean_text(body.get("to"), 600)))
    if to and not recipients_valid(recipient_list(to)):
        return jsonify({"ok": False, "error": "Enter up to 5 valid email addresses, separated by commas."}), 400
    if enabled and (not to or not all(smtp_account())):
        return jsonify({"ok": False, "error": "Set the Gmail account on the laptop and a recipient before turning alerts on."}), 400
    write_store("settings.json", {"enabled": enabled, "to": to})
    security_event("changed alert email settings", actor["email"], f"{'on' if enabled else 'off'}, to {to or 'nobody'}")
    return jsonify({"ok": True})


@app.route("/api/alerts/test", methods=["POST"])
def send_test_email():
    actor = current_user()
    if actor["role"] != "provider_admin":
        return jsonify({"ok": False, "error": "Only a provider administrator can send a test email."}), 403
    to = read_store("settings.json", {"enabled": False, "to": ""}).get("to", "")
    subject, body = alert_text("TEST", "Test message", "no terminal", "", "", datetime.now().strftime("%d %b %Y, %H:%M"), "nothing, this is a test")
    entry = send_email(to, "Proxima test email", body, must_be_on=False)
    security_event("sent a test email", actor["email"], entry["status"])
    return jsonify({"ok": entry["status"] == "sent", "status": entry["status"]})


def add_admin_from_command_line():
    # run on the laptop itself; the password is typed here and never shown, sent or saved as text
    print("Create (or reset) a provider administrator for the Proxima console.")
    email = input("Email: ").strip().lower()
    if not EMAIL_PATTERN.match(email):
        sys.exit("That is not a valid email.")
    name = input("Your name: ").strip()[:80] or email
    password = getpass.getpass(f"Password (at least {MIN_PASSWORD_LENGTH} characters, not shown): ")
    problem = password_problem(password)
    if problem:
        sys.exit(problem)
    if getpass.getpass("Same password again: ") != password:
        sys.exit("The two passwords are not the same. Nothing was saved.")
    users = [user for user in read_store("users.json", []) if user["email"] != email]
    users.append({"email": email, "name": name, "role": "provider_admin", "org": PROVIDER_ORG, "password_hash": hash_password(password)})
    write_store("users.json", users)
    security_event("administrator set from the command line", email)
    print(f"Saved in {private_folder}. Start the console and sign in with {email}.")


def read_demo_taps():
    # the logs of different days have different columns, so only logs that have the ground-truth column are used
    taps = []
    for path in sorted(glob.glob(os.path.join(log_folder, "server_demo_*.csv"))):
        with open(path, encoding="utf-8", newline="") as log_file:
            rows = list(csv.reader(log_file))
        if not rows or "relay_routed" not in rows[0] or "baseline_jump" not in rows[0]:
            continue
        header = rows[0]
        for row in rows[1:]:
            if len(row) != len(header):
                continue   # a row written with another layout
            tap = dict(zip(header, row))
            tap["route"] = tap["relay_mode"] or ("direct" if tap["relay_routed"] == "False" else "relay")
            tap["checks_fired"] = [CHECK_NAMES.get(name, name) for name in tap.get("ensemble_fired", "").split(",") if name]
            taps.append(tap)
    return taps


def tap_row(tap):
    return {"time": tap["time"].replace("T", " "), "card": tap["card_id"], "verdict": tap["verdict"], "route": tap["route"],
            "fired": tap["checks_fired"], "baseline_jump": tap["baseline_jump"], "changepoint_z": tap.get("changepoint_z", ""),
            "z_same": tap.get("z_same", ""), "gap_reason": tap.get("gap_reason", ""), "window_ppse_ms": tap.get("window_ppse_ms", ""),
            "window_gap_ms": tap.get("window_gap_ms", ""), "injected_delay_ms": tap.get("injected_delay_ms", ""),
            "firmware": tap.get("firmware", ""), "library": tap.get("library", ""), "relay_routed": tap["relay_routed"]}


@app.route("/")
def page():
    # the built interface (demo/vt_console/interface, 'npm run build')
    if not os.path.exists(os.path.join(built_interface_folder, "index.html")):
        return "The console page is not built yet: run 'npm install' then 'npm run build' in demo/vt_console/interface.", 503
    return send_from_directory(built_interface_folder, "index.html", max_age=0)


@app.route("/assets/<path:name>")
def built_assets(name):
    # file whitelist: only built page files (scripts, styles, fonts, images); send_from_directory also refuses "../"
    if not name.lower().endswith(allowed_asset_endings):
        return "not found", 404
    return send_from_directory(os.path.join(built_interface_folder, "assets"), name, max_age=3600)


@app.route("/favicon.svg")
@app.route("/apple-touch-icon.png")
@app.route("/proxima-wordmark-dark.svg")
@app.route("/proxima-icon-white.svg")
@app.route("/proxima-app-icon-512.png")
def brand_file():
    # the logo files are read from the original demo's build, nothing is copied
    return send_from_directory(demo_dist, request.path.lstrip("/"), max_age=3600)


@app.route("/sw.js")
def old_service_worker():
    # an earlier version of this console registered a service worker in the browser; this one removes itself so it cannot serve a stale page
    code = "self.addEventListener('install', () => self.skipWaiting());\n" \
           "self.addEventListener('activate', (event) => event.waitUntil(caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name)))).then(() => self.registration.unregister())));\n"
    return Response(code, mimetype="application/javascript", headers={"Cache-Control": "no-store"})


@app.route("/reader/<name>", methods=["GET", "POST"])
def reader_pass_through(name):
    # same-origin pass-through to the reader demo, so the page needs no cross-origin call. Only the listed paths are allowed.
    if name not in READER_PATHS:
        return "not found", 404
    body = request.get_data() if request.method == "POST" else None
    to_reader = urllib.request.Request(f"{reader_server_url}/{name}", data=body, method=request.method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(to_reader, timeout=120) as answer:   # a full tap takes about 6 s
            reply = answer.read()
            if name == "tap" and answer.status == 200:
                verdict = json.loads(reply).get("verdict")
                if verdict in ("RELAY", "UNCERTAIN"):
                    send_alert_in_background(f"TAP-{datetime.now().strftime('%H%M%S')}", "Suspected relay" if verdict == "RELAY" else "Verify PIN",
                                             "POS-DEMO", "Demo shop", "Proxima demo reader", datetime.now().strftime("%d %b %Y, %H:%M"),
                                             "ask for the card to be inserted (chip and PIN)")
            return Response(reply, status=answer.status, mimetype="application/json")
    except urllib.error.HTTPError as error:
        return Response(error.read(), status=error.code, mimetype="application/json")
    except Exception:
        return jsonify({"ok": False, "error": f"The reader demo is not running on {reader_server_url}."}), 502


@app.route("/api/summary")
def summary():
    taps = read_demo_taps()
    by_route_verdict = Counter((tap["route"], tap["verdict"]) for tap in taps)
    return jsonify({"taps": len(taps), "verdicts": dict(Counter(tap["verdict"] for tap in taps)),
                    "per_day": dict(sorted(Counter(tap["time"][:10] for tap in taps).items())),
                    "per_card": dict(Counter(tap["card_id"] for tap in taps)),
                    "route_verdict": [{"route": route, "verdict": verdict, "count": count} for (route, verdict), count in sorted(by_route_verdict.items())],
                    "last_tap": taps[-1]["time"].replace("T", " ") if taps else None,
                    "source": "data/demo_runs (this laptop's demo log)"})


@app.route("/api/incidents")
def incidents():
    taps = [tap for tap in read_demo_taps() if tap["verdict"] in ("RELAY", "UNCERTAIN")]
    return jsonify([tap_row(tap) for tap in taps][::-1][:200])


@app.route("/api/readers")
def readers():
    # the log has no reader id, so readers are grouped by the firmware and library they reported
    groups = {}
    for tap in read_demo_taps():
        key = (tap.get("firmware", ""), tap.get("library", ""))
        group = groups.setdefault(key, {"firmware": key[0] or "unknown", "library": key[1] or "unknown", "taps": 0, "first_seen": tap["time"], "last_seen": tap["time"]})
        group["taps"] += 1
        group["last_seen"] = tap["time"]
    return jsonify([{**group, "first_seen": group["first_seen"].replace("T", " "), "last_seen": group["last_seen"].replace("T", " ")} for group in groups.values()])


@app.route("/api/models")
def models():
    found = []
    for label, folder in (("Validated design (30 + 10 pairs)", model_folder), ("Fast mode (10 + 10 pairs)", os.path.join(model_folder, "fast_mode"))):
        config_path = os.path.join(folder, "ensemble_config.json")
        if not os.path.exists(config_path):
            continue
        config = json.load(open(config_path, encoding="utf-8"))
        files = []
        for name, expected_hash in config["files_sha256"].items():
            path = os.path.join(folder, name)
            actual_hash = hashlib.sha256(open(path, "rb").read()).hexdigest() if os.path.exists(path) else None
            files.append({"name": name, "sha256": (expected_hash or "")[:16], "size_mb": round(os.path.getsize(path) / 1e6, 1) if os.path.exists(path) else None,
                          "modified": datetime.fromtimestamp(os.path.getmtime(path)).strftime("%Y-%m-%d") if os.path.exists(path) else None,
                          "hash_ok": actual_hash == expected_hash})
        found.append({"label": label, "baseline_pairs": config["baseline_pairs"], "window_pairs": config["window_pairs"], "limit_point": config["limit_point"],
                      "limits": config["limits"], "files": files})
    return jsonify(found)


# ---------------------------------------------------------------- research evidence: the recorded dataset and the saved notebook outputs
# Nothing here is typed in by hand: the numbers are read from data/proxima_timing_dataset.csv and from the saved outputs of docs/relay_detection.ipynb.
dataset_path = os.path.join(project_root, "data", "proxima_timing_dataset.csv")
notebook_path = os.path.join(project_root, "docs", "relay_detection.ipynb")
FILTER_COLUMNS = ("card_id", "distance_mm", "data_set", "label", "command", "build", "placement", "mode")
# The steps shown on the Research page. A cell is found by the step number in its own first line ("# Step 6.2: ..."),
# not by its position, because cells have been added to the notebook since this list was first written.
NOTEBOOK_STEPS = ["1", "1c", "2", "4.1b", "4.2", "5", "6.1", "6.2", "6.3", "7", "8.1", "8.2", "9.2"]
dataset_cache = {}


def load_dataset():
    if "frame" not in dataset_cache:
        import pandas as pd
        dataset_cache["frame"] = pd.read_csv(dataset_path, dtype=str, keep_default_na=False)
    return dataset_cache["frame"]


def filtered_dataset():
    frame = load_dataset()
    for column in FILTER_COLUMNS:
        value = request.args.get(column, "")
        if value:
            frame = frame[frame[column] == value]
    session = request.args.get("session", "").strip()
    if session:
        frame = frame[frame["session_id"].str.contains(session, regex=False)]
    return frame


@app.route("/api/research/dataset")
def research_dataset():
    import pandas as pd
    frame = load_dataset()
    facets = {column: [{"value": value, "rows": int(count)} for value, count in frame[column].value_counts().sort_index().items()] for column in FILTER_COLUMNS}
    # timing statistics use only clean genuine rows: not a warm-up row, the card answered ok
    clean = frame[(frame["warmup"] == "0") & (frame["ok"] == "1") & (frame["label"] == "genuine")].copy()
    clean["rtt_ms"] = pd.to_numeric(clean["rtt_card_us"], errors="coerce") / 1000
    cards = []
    for card, card_rows in frame.groupby("card_id"):
        entry = {"card": card, "rows": int(len(card_rows)), "sessions": int(card_rows["session_id"].nunique()), "genuine_rows": int((card_rows["label"] == "genuine").sum()),
                 "delayed_rows": int((card_rows["label"] == "delayed").sum()), "data_sets": sorted(card_rows["data_set"].unique()), "distances": []}
        for distance, part in sorted(clean[clean["card_id"] == card].groupby("distance_mm"), key=lambda item: int(item[0])):
            row = {"distance_mm": int(distance), "sessions": int(part["session_id"].nunique())}
            for command in ("PPSE", "AID"):
                values = part.loc[part["command"] == command, "rtt_ms"].dropna()
                row[command.lower()] = {"median": round(float(values.median()), 2), "q25": round(float(values.quantile(0.25)), 2), "q75": round(float(values.quantile(0.75)), 2), "n": int(len(values))} if len(values) else None
            entry["distances"].append(row)
        cards.append(entry)
    return jsonify({"rows": int(len(frame)), "sessions": int(frame["session_id"].nunique()), "columns": list(frame.columns), "facets": facets, "cards": cards,
                    "source": "data/proxima_timing_dataset.csv", "size_mb": round(os.path.getsize(dataset_path) / 1e6, 1), "saved": datetime.fromtimestamp(os.path.getmtime(dataset_path)).strftime("%Y-%m-%d %H:%M"),
                    "unit_note": "rtt_card_us is microseconds; timing statistics here are in milliseconds, genuine rows only, warm-up rows and failed reads left out"})


@app.route("/api/research/rows")
def research_rows():
    frame = filtered_dataset()
    size = min(max(int(request.args.get("size", 25)), 1), 200)
    page = max(int(request.args.get("page", 1)), 1)
    part = frame.iloc[(page - 1) * size: page * size]
    return jsonify({"total": int(len(frame)), "page": page, "size": size, "columns": list(frame.columns), "rows": part.values.tolist()})


@app.route("/api/research/filtered.csv")
def research_filtered_csv():
    return Response(filtered_dataset().to_csv(index=False), mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=proxima-filtered.csv"})


@app.route("/api/research/full.csv")
def research_full_csv():
    return send_from_directory(os.path.dirname(dataset_path), os.path.basename(dataset_path), as_attachment=True)


def notebook_output(cell):
    text = ""
    for part in cell.get("outputs", []):
        if part.get("output_type") == "stream":
            text += "".join(part["text"])
        elif "data" in part and "text/plain" in part["data"]:
            text += "".join(part["data"]["text/plain"])
    return re.sub(r"<Figure size[^>]*>", "", text).strip("\n")


def parse_model_table(text):
    # The notebook prints the comparison as a pandas table that is wrapped in two parts.
    # Part 1: index, model name, ROC-AUC, PR-AUC, false alarm %.  Part 2: index, detection %, precision %, F1.
    # The numbers are copied as printed, in the order [ROC-AUC, PR-AUC, false alarm %, detection %, precision %, F1].
    names, first_part, second_part = {}, {}, {}
    for line in text.split("\n"):
        line = line.rstrip().rstrip("\\").rstrip()   # a wrapped pandas table ends its lines with a backslash
        name_row = re.match(r"^\s*(\d+)\s+(.+?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s*$", line)
        number_row = re.match(r"^\s*(\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)(?:\s+[A-Za-z].*)?$", line)   # the last row may carry a sentence the notebook printed right after the table
        if number_row:   # checked first: a part-2 row would also fit the name pattern
            second_part[number_row.group(1)] = [float(number_row.group(k)) for k in (2, 3, 4)]
        elif name_row:
            names[name_row.group(1)] = name_row.group(2)
            first_part[name_row.group(1)] = [float(name_row.group(k)) for k in (3, 4, 5)]
    rows = [{"name": names[index], "values": first_part[index] + second_part[index]} for index in names if index in second_part]
    return {"columns": ["ROC-AUC", "PR-AUC", "False alarm %", "Detection %", "Precision %", "F1"], "rows": rows}


def parse_confusion(text):
    genuine = re.search(r"really genuine\s+(\d+)\s+(\d+)", text)
    relay = re.search(r"really relay\s+(\d+)\s+(\d+)", text)
    if not genuine or not relay:
        return None
    true_genuine, false_relay, false_genuine, true_relay = int(genuine.group(1)), int(genuine.group(2)), int(relay.group(1)), int(relay.group(2))
    return {"called_genuine_really_genuine": true_genuine, "called_relay_really_genuine": false_relay, "called_genuine_really_relay": false_genuine, "called_relay_really_relay": true_relay,
            "false_alarm_percent": round(100 * false_relay / (true_genuine + false_relay), 1), "detection_percent": round(100 * true_relay / (false_genuine + true_relay), 1)}


def parse_situations(text):
    # The notebook prints three wrapped tables one under the other (robust z-score rule, without the standard-deviation rule, OR-ensemble),
    # each with the same situations in the same order: "name   value [low-high]". Then a per-card table.
    cells = []
    for line in text.split("\n"):
        found = re.search(r"(\d+\.\d+) \[\s*(\d+\.\d+)-\s*(\d+\.\d+)\]", line)
        if found:
            cells.append((line[:found.start()].strip(), {"value": float(found.group(1)), "low": float(found.group(2)), "high": float(found.group(3))}))
    situations, per_card = [], []
    if cells:
        count = next((k for k in range(1, len(cells)) if cells[k][0] == cells[0][0]), len(cells))   # situations per table
        for k in range(count):
            situations.append({"name": cells[k][0], "columns": [cells[part * count + k][1] for part in range(3) if part * count + k < len(cells)]})
    for line in text.split("\n"):
        tokens = line.split()
        if len(tokens) == 4 and tokens[0].startswith("card_") and all(re.fullmatch(r"\d+\.\d+", token) for token in tokens[1:]):
            per_card.append({"card": tokens[0], "false_alarm": float(tokens[1]), "one_ms": float(tokens[2]), "early_onset_hop": float(tokens[3])})
    return {"column_names": ["Robust z-score rule", "OR-ensemble without the standard-deviation rule", "OR-ensemble"], "situations": situations, "per_card": per_card}


def parse_tradeoff(text):
    # A pandas table wrapped in three parts (3 + 3 + 2 numbers per row); rows are put back together by their index.
    parts = []
    for line in text.split("\n"):
        tokens = line.replace("\\", " ").split()
        if not tokens or not re.fullmatch(r"\d+", tokens[0]):
            continue
        numbers = []
        for token in tokens[1:]:
            if not re.fullmatch(r"-?\d+\.\d+", token):
                break
            numbers.append(float(token))
        if len(numbers) < 2:
            continue
        if tokens[0] == "0":
            parts.append({})
        if parts:
            parts[-1][int(tokens[0])] = numbers
    rows = []
    if parts:
        for index in sorted(parts[0]):
            row = []
            for part in parts:
                row += part.get(index, [])
            rows.append(row)
    return {"columns": ["Limit point", "Ensemble false alarm %", "Ensemble 1 ms %", "Ensemble early-onset hop %", "Ensemble caching %", "Z-score false alarm %", "Z-score 1 ms %", "Z-score early-onset hop %"], "rows": rows}


@app.route("/api/research/notebook")
def research_notebook():
    notebook = json.load(open(notebook_path, encoding="utf-8"))
    steps = []
    for cell_index, cell in enumerate(notebook["cells"]):
        if cell["cell_type"] != "code":
            continue
        source = "".join(cell["source"]).strip().split("\n")
        found = re.match(r"# Step ([0-9]+(?:\.[0-9]+)?[a-z]?):", source[0])
        if not found or found.group(1) not in NOTEBOOK_STEPS:
            continue
        step = found.group(1)
        text = notebook_output(cell)
        entry = {"step": step, "cell": cell_index, "title": source[0].lstrip("# ").strip(), "text": text}
        if step == "4.2":
            entry["models"] = parse_model_table(text)
        elif step == "6.1":
            entry["confusion"] = parse_confusion(text)
        elif step == "6.2":
            entry["situations"] = parse_situations(text)
        elif step == "6.3":
            entry["tradeoff"] = parse_tradeoff(text)
        steps.append(entry)
    return jsonify({"source": "docs/relay_detection.ipynb", "saved": datetime.fromtimestamp(os.path.getmtime(notebook_path)).strftime("%Y-%m-%d %H:%M"), "steps": steps})


if __name__ == "__main__":
    if sys.argv[1:] == ["add-admin"]:
        add_admin_from_command_line()
        sys.exit()
    if sys.argv[1:] == ["verify-log"]:
        intact, message = verify_security_log(os.path.join(private_folder, "security.log"))
        print(("OK: " if intact else "BROKEN: ") + message)
        sys.exit(0 if intact else 1)
    port = int(os.environ.get("PORT", 5100))   # a launcher can choose another port
    print(f"Proxima console for VirtuThinko (prototype). Open http://127.0.0.1:{port}")
    app.run(host="127.0.0.1", port=port, debug=False)
