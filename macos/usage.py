"""Read only account-wide usage through the installed Codex stdio protocol."""
import json
import signal
import subprocess
import sys

def collect(cli):
    server = subprocess.Popen([cli, 'app-server', '--stdio'], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    def send(method, request_id=None, params=None):
        msg = {'method': method}
        if request_id is not None:
            msg['id'] = request_id
        if params is not None:
            msg['params'] = params
        server.stdin.write(json.dumps(msg) + '\n')
        server.stdin.flush()
    def reply(request_id):
        for line in server.stdout:
            msg = json.loads(line)
            if msg.get('id') == request_id:
                return msg.get('result') or {}
        return {}
    def timeout(*_):
        raise TimeoutError()
    try:
        signal.signal(signal.SIGALRM, timeout)
        signal.alarm(20)
        send('initialize', 1, {'clientInfo': {'name':'closure_pet','title':'Closure Pet','version':'1.3.0'}})
        reply(1)
        send('initialized')
        send('account/rateLimits/read', 2)
        limits = reply(2).get('rateLimits') or {}
        rows = []
        for key in ['primary','secondary']:
            window = limits.get(key) or {}
            used, minutes = window.get('usedPercent'), window.get('windowDurationMins')
            if isinstance(used,(int,float)) and isinstance(minutes,int):
                rows.append(f'{minutes} 分钟窗口剩余 {100-used:g}%')
        if not rows:
            rows.append('官方额度暂无返回')
        send('account/usage/read', 3)
        total = (reply(3).get('summary') or {}).get('lifetimeTokens')
        rows.append('账户累计 Token：' + (f'{total:,}' if isinstance(total,int) else '暂无返回'))
        return rows
    finally:
        signal.alarm(0)
        server.kill()
        server.wait()
if __name__ == '__main__':
    try:
        rows = collect(sys.argv[1])
    except (OSError, ValueError, TimeoutError):
        rows = ['官方接口暂不可用']
    print('\n'.join(rows + ['当前桌面对话的本轮及累计 Token 未接入']))
