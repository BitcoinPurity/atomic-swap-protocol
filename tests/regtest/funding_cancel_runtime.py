"""Signed-agreement funding cancellation through the regtest runtime journal."""
import json
import subprocess



def fixture(binary, request):
    result = subprocess.run(
        [binary, '--public-regtest-fixtures'], input=json.dumps(request),
        capture_output=True, text=True,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout)
