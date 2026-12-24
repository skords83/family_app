#!/usr/bin/env python3
"""Einmalige Migration: Dockhand-Secrets des Stacks `family` in die Stack-.env übernehmen.

Warum: deploy.sh rendert die Compose-Datei ohne Dockhand. Dockhand-Secrets liegen
verschlüsselt in seiner Datenbank und werden nur bei Dockhand-eigenen Deployments als
Shell-Umgebung mitgegeben. Danach soll die .env die einzige Quelle sein.

Ablauf mit --apply (als root auf Sleipnir):
  1. Werte aus dem laufenden Backend-Container lesen (das, was gerade wirkt).
  2. Sperre wie deploy.sh (.deploy.lock), damit kein Deployment parallel läuft.
  3. Sicherung: .env und Dockhand-DB (SQLite-Backup-API) nach
     /root/family-secrets-migration-<ts>/ (0700).
  4. Neue .env atomar schreiben (Temp-Datei O_EXCL 0600, fsync, rename), Modus 0600.
  5. Prüfen: `docker compose config` ohne Dockhand-Umgebung muss für backend, frontend
     und postgres exakt die laufende Umgebung ergeben und die Heizungssperre enthalten.
     Sonst wird die alte .env wiederhergestellt.
  6. Die drei Secret-Einträge des Stacks aus der Dockhand-DB löschen, in einer
     Transaktion (dieselbe Wirkung wie das Entfernen in der Dockhand-Oberfläche).

Ohne --apply: nur Prüfung, nichts wird geschrieben.
--rollback <dir>: .env und die Secret-Einträge aus der Sicherung wiederherstellen.

Ausgegeben werden nur Variablennamen, Längen und Ergebnisse, nie Werte.
"""
import fcntl
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time

STACK = "/var/lib/docker/volumes/docker_dockhand_data/_data/stacks/Sleipnir/family"
DB = "/var/lib/docker/volumes/docker_dockhand_data/_data/db/dockhand.db"
PROJECT = "family"
KEYS = ("FAMILY_APP_PASSWORD_URI", "FAMILY_HEATING_CONTROL_TOKEN", "FAMILY_TELEMETRY_TOKEN")
EMPTY_OK = ("APPLIANCE_WEBHOOK_SECRET",)  # bisher ungesetzt: leer eintragen, Wirkung unverändert
LOCK = {"HEATING_CONTROL_P0": "true", "HEATING_CONTROL_ENABLED": "true",
        "HEATING_CONTROL_WRITE": "false", "HEATING_CONTROL_RELEASE": "disabled",
        "HEATING_SOURCE": "loki", "TZ": "Europe/Berlin"}
PLAIN = re.compile(r"[A-Za-z0-9._~%+/=:@-]*")


def die(msg):
    print(f"STOP {msg}", file=sys.stderr)
    sys.exit(1)


def container_env(svc):
    out = subprocess.run(["docker", "inspect", f"{PROJECT}-{svc}-1"], capture_output=True, text=True)
    if out.returncode != 0:
        die(f"Container {PROJECT}-{svc}-1 nicht gefunden")
    return dict(e.split("=", 1) for e in json.loads(out.stdout)[0]["Config"]["Env"])


def wanted_values():
    env = container_env("backend")
    m = re.fullmatch(r"postgresql://family_app:([^@]+)@postgres:5432/family_organizer", env.get("DATABASE_URL", ""))
    if not m:
        die("DATABASE_URL hat nicht das erwartete Format")
    vals = {"FAMILY_APP_PASSWORD_URI": m.group(1)}
    for k in KEYS[1:]:
        if not env.get(k):
            die(f"{k} ist im laufenden Backend leer")
        vals[k] = env[k]
    for k in EMPTY_OK:
        if env.get(k):
            die(f"{k} ist im Container gesetzt, Migration erwartet ihn leer")
        vals[k] = ""
    for k, v in vals.items():
        if "\n" in v or "'" in v or "$" in v:
            die(f"{k} enthält Zeichen, die in einer .env nicht sicher darstellbar sind")
    return vals


def env_keys(text):
    return set(re.findall(r"(?m)^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=", text))


def render_matches(env_file=None):
    """True, wenn die gerenderte Umgebung (ohne Dockhand-Shell-Variablen) den laufenden Containern entspricht."""
    clean = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": "/root"}
    extra = ["--env-file", env_file] if env_file else []
    p = subprocess.run(["docker", "compose", "-p", PROJECT, *extra, "config", "--format", "json"],
                       cwd=STACK, env=clean, capture_output=True, text=True)
    missing = sorted(set(re.findall(r'"([A-Za-z_][A-Za-z0-9_]*)" variable is not set', p.stderr))
                     | set(re.findall(r"required variable ([A-Za-z_][A-Za-z0-9_]*) is missing", p.stderr)))
    if p.returncode != 0 or missing:
        print(f"  Render: fehlende Variablen {missing or '(Compose-Fehler, Ausgabe unterdrückt)'}")
        return False
    cfg = json.loads(p.stdout)
    ok = True
    for svc in ("backend", "frontend", "postgres"):
        want = {k: "" if v is None else str(v) for k, v in (cfg["services"][svc].get("environment") or {}).items()}
        have = container_env(svc)
        diff = sorted(k for k in want if have.get(k) != want[k])
        print(f"  Render {svc}: {len(want)} Variablen, abweichend: {diff or 'keine'}")
        ok &= not diff
    be = {k: "" if v is None else str(v) for k, v in (cfg["services"]["backend"].get("environment") or {}).items()}
    bad = sorted(k for k, v in LOCK.items() if be.get(k) != v)
    if bad:
        print(f"  Heizungssperre im Render abweichend: {bad}")
        ok = False
    return ok


def dockhand_secret_rows(con):
    return con.execute("select id, stack_name, environment_id, key, value, is_secret, created_at, updated_at "
                       "from stack_environment_variables where stack_name = ?", (PROJECT,)).fetchall()


def write_env_atomic(text):
    path = os.path.join(STACK, ".env")
    st = os.stat(path)
    tmp = os.path.join(STACK, f".env.migrate.{os.getpid()}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, text.encode())
        os.fchown(fd, st.st_uid, st.st_gid)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, path)
    dfd = os.open(STACK, os.O_RDONLY)
    os.fsync(dfd)
    os.close(dfd)


def lock():
    fh = open(os.path.join(STACK, ".deploy.lock"), "a")
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        die("Ein Deployment läuft gerade (.deploy.lock)")
    return fh


def rollback(bdir):
    bdir = os.path.realpath(bdir)
    if not bdir.startswith("/root/family-secrets-migration-") or not os.path.isfile(f"{bdir}/env"):
        die("Ungültiges Sicherungsverzeichnis")
    _l = lock()
    with open(f"{bdir}/env") as f:
        write_env_atomic(f.read())
    os.chmod(os.path.join(STACK, ".env"), int(open(f"{bdir}/env.mode").read(), 8))
    src = sqlite3.connect(f"file:{bdir}/dockhand.db?mode=ro", uri=True)
    rows = [r for r in dockhand_secret_rows(src) if r[3] in KEYS]
    con = sqlite3.connect(DB, timeout=10)
    with con:
        for r in rows:
            con.execute("insert or replace into stack_environment_variables "
                        "(id, stack_name, environment_id, key, value, is_secret, created_at, updated_at) "
                        "values (?,?,?,?,?,?,?,?)", r)
    print(f"Zurückgerollt: .env wiederhergestellt, {len(rows)} Dockhand-Secrets wieder eingetragen: {[r[3] for r in rows]}")


def main():
    if os.geteuid() != 0:
        die("Als root ausführen")
    args = sys.argv[1:]
    if args[:1] == ["--rollback"] and len(args) == 2:
        return rollback(args[1])
    if args not in ([], ["--apply"]):
        die("Aufruf: migrate-dockhand-secrets.py [--apply | --rollback <sicherung>]")
    apply = args == ["--apply"]

    vals = wanted_values()
    envpath = os.path.join(STACK, ".env")
    cur = open(envpath).read()
    present = env_keys(cur)
    ro = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    rows = dockhand_secret_rows(ro)
    ro.close()
    secret_keys = sorted(r[3] for r in rows if r[5])
    plain_rows = sorted(r[3] for r in rows if not r[5])
    print(f"Dockhand-Secrets des Stacks: {secret_keys}; weitere DB-Einträge: {plain_rows or 'keine'}")
    unknown = sorted(set(secret_keys) - set(KEYS))
    if unknown or plain_rows:
        die(f"Unerwartete Dockhand-Einträge {unknown + plain_rows}, Migration nicht vorgesehen")

    add = [k for k in vals if k not in present]
    for k in vals:
        print(f"  {k}: {'schon in .env' if k in present else f'neu, Länge {len(vals[k])}'}")
    if not add and not secret_keys:
        print("Nichts zu tun: .env vollständig, keine Dockhand-Secrets.")
        return
    lines = []
    for k in add:
        v = vals[k]
        lines.append(f"{k}={v}" if PLAIN.fullmatch(v) else f"{k}='{v}'")
    new = cur if not lines else (cur.rstrip("\n") + "\n\n# Aus Dockhand-Secrets übernommen "
                                 f"({time.strftime('%Y-%m-%d')}), seitdem einzige Quelle\n" + "\n".join(lines) + "\n")
    if not apply:
        import tempfile
        with tempfile.TemporaryDirectory(prefix="family-migrate-") as td:
            cand = os.path.join(td, "env")
            fd = os.open(cand, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.write(fd, new.encode())
            os.close(fd)
            print("Prüfung der künftigen .env (temporäre Kopie):")
            if not render_matches(cand):
                die("Künftige .env ergäbe eine abweichende Konfiguration")
        print(f"Probelauf: würde {len(lines)} Zeile(n) anhängen, .env auf 0600 setzen und "
              f"{len(secret_keys)} Dockhand-Secret(s) entfernen. Mit --apply ausführen.")
        return

    _l = lock()
    ts = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    bdir = f"/root/family-secrets-migration-{ts}"
    os.mkdir(bdir, 0o700)
    shutil.copy2(envpath, f"{bdir}/env")
    os.chmod(f"{bdir}/env", 0o600)
    with open(f"{bdir}/env.mode", "w") as f:
        f.write(oct(os.stat(envpath).st_mode & 0o777)[2:])
    src = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    dst = sqlite3.connect(f"{bdir}/dockhand.db")
    src.backup(dst)
    dst.close()
    src.close()
    os.chmod(f"{bdir}/dockhand.db", 0o600)
    print(f"Sicherung: {bdir}")

    if lines:
        write_env_atomic(new)
    os.chmod(envpath, 0o600)
    print("Prüfung der neuen .env:")
    if not render_matches():
        with open(f"{bdir}/env") as f:
            write_env_atomic(f.read())
        os.chmod(envpath, int(open(f"{bdir}/env.mode").read(), 8))
        die("Gerenderte Konfiguration weicht ab, alte .env wiederhergestellt. Dockhand-DB unverändert.")

    con = sqlite3.connect(DB, timeout=10)
    with con:
        n = con.execute(f"delete from stack_environment_variables where stack_name = ? and is_secret = 1 "
                        f"and key in ({','.join('?' * len(KEYS))})", (PROJECT, *KEYS)).rowcount
    con.close()
    print(f"Dockhand-Secrets entfernt: {n}. Die .env ist jetzt die einzige Quelle.")
    print(f"Rückgängig: python3 {os.path.abspath(sys.argv[0])} --rollback {bdir}")


if __name__ == "__main__":
    main()
