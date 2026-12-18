"""Run an isolated local MongoDB transaction and optionally the Express/ML fixture."""
import argparse
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--backend", type=Path, help="Path to an installed backend checkout")
<<<<<<< HEAD
=======
    parser.add_argument("--replay", choices=["test","serve","browser","portal-tests","portal-browser","portal-serve"])
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
    args = parser.parse_args()
    mongod = shutil.which("mongod") or r"C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe"
    shell = shutil.which("mongosh")
    if not shell or not Path(mongod).exists():
        raise SystemExit("Install mongod and mongosh first")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    host = f"127.0.0.1:{port}"
    uri = f"mongodb://{host}/?directConnection=true&serverSelectionTimeoutMS=3000"
    env = dict(os.environ, MONGOSH_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1")
    rs = "demo" + secrets.token_hex(5)
    with tempfile.TemporaryDirectory(prefix="epiwatch-db-") as tmp:
        log = Path(tmp)/"mongo.log"
        server = subprocess.Popen([mongod,"--dbpath",tmp,"--logpath",str(log),
            "--bind_ip","127.0.0.1","--port",str(port),"--replSet",rs,
            "--oplogSize","64","--wiredTigerCacheSizeGB","0.25","--setParameter",
            "diagnosticDataCollectionEnabled=false"],env=env)
        try:
            for _ in range(150):
                if server.poll() is not None:
                    raise RuntimeError(log.read_text()[-800:] if log.exists() else "MongoDB startup failed")
                try:
                    with socket.create_connection(("127.0.0.1",port),timeout=.2):
                        break
                except OSError:
                    time.sleep(.1)
            else:
                raise TimeoutError("Local MongoDB did not start")
            check = """
            const admin=db.getSiblingDB("admin");
            if(Number(admin.serverStatus().pid)!==PID) throw Error("Unexpected MongoDB process");
            assert(admin.runCommand({replSetInitiate:{_id:"SETNAME",members:[{_id:0,host:"HOSTNAME"}]}}).ok);
            for(let i=0;i<100 && !admin.runCommand({hello:1}).isWritablePrimary;i++) sleep(100);
            assert(admin.runCommand({hello:1}).isWritablePrimary);
            const session=db.getMongo().startSession();
            const rows=session.getDatabase("epiwatch_probe").alerts;
            session.startTransaction();
            rows.insertOne({district:"MH-D16",tier:"high"});
            session.commitTransaction();
            assert.equal(rows.countDocuments({tier:"high"}),1);
            session.startTransaction();
            rows.insertOne({district:"MH-D17",tier:"watch"});
            session.abortTransaction();
            assert.equal(rows.countDocuments({}),1);
            session.endSession();
            print("MongoDB primary, commit, read and rollback passed");
            """.replace("PID",str(server.pid)).replace("SETNAME",rs).replace("HOSTNAME",host)
            subprocess.run([shell,uri,"--quiet","--norc","--eval",check],check=True,timeout=45,env=env)
            if args.backend:
                backend=args.backend.resolve()
                if not (backend/"node_modules/mongoose/package.json").exists():
                    raise SystemExit("Backend dependencies missing. Run npm ci in the backend folder.")
                env["TEST_MONGODB_URI"]=f"mongodb://{host}/epiwatch_test?replicaSet={rs}&directConnection=true"
<<<<<<< HEAD
                subprocess.run([sys.executable,str(backend/"tests/live_aiml.py")],cwd=ROOT,env=env,check=True)
=======
                if args.replay=="portal-tests":
                    subprocess.run(["node","node_modules/vitest/vitest.mjs","run","tests/portal.test.js",
                                    "--testTimeout=30000","--hookTimeout=60000"],cwd=backend,env=env,check=True)
                elif args.replay in ("portal-browser","portal-serve"):
                    subprocess.run(["node","scripts/run/portal-browser.mjs",str(backend),args.replay],cwd=ROOT,env=env,check=True)
                elif args.replay:
                    subprocess.run([sys.executable,"-m","pipelines.generation.service_check",
                                    "--integrate",str(backend),args.replay],cwd=ROOT,env=env,check=True)
                else:
                    subprocess.run([sys.executable,str(backend/"tests/live_aiml.py")],cwd=ROOT,env=env,check=True)
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=15)


if __name__=="__main__":
    main()


