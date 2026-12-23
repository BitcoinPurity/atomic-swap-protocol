"""Exercise the user-facing recovery CLI with public local regtest fixture keys."""
import json
import select
import subprocess


def run_cli(binary, path, config, command, mode=None, during=None, approval_context=None):
    path.write_text(json.dumps({**config, 'command': command}))
    if mode is None:
        result = subprocess.run([binary, '--config', str(path)], capture_output=True,
                                text=True, timeout=45, check=True)
        return json.loads(result.stdout)
    process = subprocess.Popen([binary, '--config', str(path)], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        assert select.select([process.stdout], [], [], 45)[0], 'CLI review timeout'
        line = process.stdout.readline()
        assert line, f'CLI exited before review in {mode}, code {process.wait(timeout=10)}: {process.stderr.read()}'
        review = json.loads(line)
        assert review['status'] == 'awaiting_approval'
        if during:
            during()
        if mode == 'timeout':
            code = process.wait(timeout=40)
        else:
            if mode != 'eof':
                process.stdin.write(json.dumps({'approve': mode != 'deny',
                    'context': approval_context if approval_context is not None else '00' * 32 if mode == 'wrong_context' else review['context']}) + '\n')
            process.stdin.close()
            code = process.wait(timeout=45)
        output = process.stdout.read()
        assert 'private_marker' not in output + process.stderr.read()
        return {'review': review, 'exit_code': code,
                'result': json.loads(output) if output else None}
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
