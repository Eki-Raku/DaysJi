"""Run from the repository root with PYTHONPATH=. and server test dependencies."""
import json
import subprocess
from pathlib import Path
from server.tests.test_api import API

case = API()
case.setUp()
maximum_in = maximum_out = pages = writes = 0
try:
    token = case.login()["token"]
    with subprocess.Popen(["node", str(Path(__file__).with_name("sync-scale.mjs"))],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as client:
        try:
            for request in client.stdout:
                body = json.loads(request)
                response = case.post("sync", body, token)
                size = len(response.request.content)
                output = len(response.content)
                maximum_in, maximum_out = max(maximum_in, size), max(maximum_out, output)
                assert response.status_code == 200, response.status_code
                assert max(size, output) < 8 * 1024 * 1024
                writes += bool(body.get("changes"))
                pages += bool(body.get("page", {}).get("after"))
                print("changes", len(body.get("changes", [])), "request", size, "response", output, flush=True)
                client.stdin.write(response.content + b"\n")
                client.stdin.flush()
        finally:
            client.stdin.close()
        assert client.wait(timeout=30) == 0
    assert writes > 10 and pages >= 9
    print("PASS writes", writes, "continuations", pages, "max request", maximum_in, "max response", maximum_out)
finally:
    case.doCleanups()
