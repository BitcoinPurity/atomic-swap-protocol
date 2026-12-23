from array import array
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import subprocess
import time

out = Path('/evidence')
debug_log = out / 'orca.log'
pcm = out / 'speech.pcm'
actions = []
base = 'http://127.0.0.1:18080/atomicswap/'

def eventually(predicate, label, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(.12)
    raise RuntimeError(f'timeout: {label}')

def connect():
    try:
        connection = socket.create_connection(('127.0.0.1', 2828), timeout=1)
    except OSError:
        return None
    connection.settimeout(20)
    return connection

connection = eventually(connect, 'Marionette', 35)
stream = connection.makefile('rb')
def read_packet():
    prefix = bytearray()
    while (current := stream.read(1)) != b':':
        if not current:
            raise EOFError('Marionette closed')
        prefix.extend(current)
    return json.loads(stream.read(int(prefix)))

hello = read_packet()
assert hello['applicationType'] == 'gecko'
next_id = 0
def command(name, args):
    global next_id
    next_id += 1
    payload = json.dumps([0, next_id, name, args]).encode()
    connection.sendall(str(len(payload)).encode() + b':' + payload)
    kind, call_id, error, result = read_packet()
    if kind != 1 or call_id != next_id or error is not None:
        raise RuntimeError(f'{name}: {error}')
    return result

def execute(code, *args):
    return command('WebDriver:ExecuteScript', {'script': code, 'args': args})['value']

def keyboard(*args):
    subprocess.run(['xdotool',*args],check=True,timeout=15)

def focus(selector):
    assert execute("const e=document.querySelector(arguments[0]); e.focus(); return document.activeElement===e", selector)

def confirmations():
    return execute("""return ['wallet-lock','backup-restore-open','recovery-open'].map(id => document.getElementById(id).disabled)""")

def find_speech(marker, offset):
    for line in debug_log.read_bytes()[offset:].decode('utf-8','replace').splitlines():
        if 'SPEECH OUTPUT:' in line and marker in line:
            return line.split('SPEECH OUTPUT:',1)[1].strip()
    return None

def speak_action(name, marker, action, page_effect):
    time.sleep(2)
    log_offset = debug_log.stat().st_size
    pcm_offset = pcm.stat().st_size // 2 * 2
    action()
    eventually(page_effect, f'DOM result for {name}')
    spoken = eventually(lambda: find_speech(marker, log_offset), f'Orca utterance for {name}')
    streams = subprocess.check_output(['pactl','list','sink-inputs'],text=True)
    (out/'speaker-streams.txt').open('a').write(name+'\n'+streams+'\n')
    time.sleep(4)
    size = pcm.stat().st_size
    with pcm.open('rb') as recording:
        recording.seek(pcm_offset)
        data = recording.read((size-pcm_offset)//2*2)
    samples = array('h')
    samples.frombytes(data)
    active_samples = sum(abs(sample) > 80 for sample in samples)
    assert active_samples > 1100, f'no synthesized audio in {name}'
    audio = {'samples':len(samples),'active_samples':active_samples,'peak':max(map(abs,samples)),
             'pcm_start_byte':pcm_offset,'pcm_end_byte':pcm_offset+len(data)}
    actions.append({'step':name,'marker':marker,'orca_output':spoken,**audio})
    (out/'actions.json').write_text(json.dumps(actions,ensure_ascii=False,indent=2)+'\n')
    print(name, 'Orca output and PCM verified', flush=True)

def fill(selector, value):
    assert execute("""const input = document.querySelector(arguments[0]);
        input.value = arguments[1]; input.dispatchEvent(new Event('input', {bubbles: true}));
        return input.value === arguments[1];""", selector, value)

def fill_public_settings(bitcoin_profile='1'*64, purity_profile='2'*64):
    for selector,value in (
        ('#trading-relays','ws://127.0.0.1:19991/ws\nws://127.0.0.1:19992/ws'),
        ('#bitcoin-chain','http://127.0.0.1:19993/v1/query'),
        ('#purity-chain','http://127.0.0.1:19994/v1/query'),
        ('#bitcoin-profile',bitcoin_profile),('#purity-profile',purity_profile),
    ):
        fill(selector,value)

def observe_recovery():
    command('WebDriver:Navigate', {'url':base+'trading.html'})
    fill_public_settings()
    execute("document.getElementById('trading-settings').requestSubmit()")
    eventually(lambda: execute("return !!localStorage.getItem('purity-trading-public-v1')"), 'saved fixture settings')
    # Start with a fresh, unfunded wallet generated in this disposable profile.
    focus('#wallet-generate')
    keyboard('key','--clearmodifiers','Return')
    unlock_key = execute("return document.getElementById('wallet-key').value")
    assert len(unlock_key)==64 and execute("return document.getElementById('wallet-key').type==='password'")
    focus('#wallet-retained')
    keyboard('key','--clearmodifiers','space')
    eventually(lambda: execute("return !document.getElementById('wallet-create').disabled"), 'create wallet gate')
    focus('#wallet-create')
    speak_action('create local wallet','Wallet unlocked (local only)',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return document.getElementById('wallet-status').textContent.includes('Wallet unlocked')"))
    focus('#session-create')
    keyboard('key','Return')
    eventually(lambda: execute("return document.getElementById('session-key-status').textContent.includes('Trade key saved and encrypted')"), 'create original session')
    original_session = execute("return document.getElementById('session-id').value")
    assert len(original_session)==64
    focus('#recovery-generate')
    keyboard('key','--clearmodifiers','Return')
    backup_key = execute("return document.getElementById('recovery-backup-key').value")
    assert len(backup_key)==64 and backup_key!=unlock_key and execute("return document.getElementById('recovery-backup-key').type==='password'")
    focus('#recovery-retained')
    keyboard('key','--clearmodifiers','space')
    eventually(lambda: execute("return !document.getElementById('recovery-export').disabled"), 'archive export gate')
    focus('#recovery-export')
    speak_action('export encrypted archive','Full encrypted archive downloaded',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return document.getElementById('recovery-status').textContent.includes('Full encrypted archive downloaded')"))
    packet, = eventually(lambda: sorted((out/'downloads').glob('purity-wallet-recovery-*.json')), 'actual Firefox archive download')
    payload=packet.read_bytes()
    assert unlock_key.encode() not in payload and backup_key.encode() not in payload
    focus('#wallet-lock')
    speak_action('lock local wallet','Wallet locked; Unlock not authorized transactions',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return document.activeElement.id==='wallet-key' && !document.getElementById('wallet-key').value"))
    fill('#recovery-backup-key',backup_key)
    fill('#recovery-unlock-key',unlock_key)
    element=command('WebDriver:FindElement',{'using':'css selector','value':'#recovery-file'})
    element=element.get('value',element)
    assert len(element)==1
    command('WebDriver:ElementSendKeys',{'id':next(iter(element.values())),'text':str(packet)})
    eventually(lambda: execute("return !document.getElementById('recovery-import').disabled"), 'archive import gate')
    focus('#recovery-import')
    speak_action('import a real encrypted archive','Archive authenticated and isolated',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return document.getElementById('recovery-status').textContent.includes('Archive authenticated and isolated')"))
    focus('#recovery-review-archive')
    speak_action('review archive read-only','Original archive review: 1 session',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return document.getElementById('recovery-archive-summary').textContent.includes('Original archive review: 1 session')"))
    report=execute("return JSON.parse(document.getElementById('recovery-archive-history').textContent)")
    assert [s['session_id'] for s in report['sessions']]==[original_session]
    assert report['archive_authenticated'] and report['root_authenticated'] and report['recovery_only']
    permissions=['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated']
    assert all(report[key] is False for key in permissions)
    focus('#recovery-close')
    speak_action('close the isolated archive','Isolated archive closed',lambda: keyboard('key','--clearmodifiers','Return'),
                 lambda: execute("return !document.getElementById('recovery-backup-key').value && !document.getElementById('recovery-unlock-key').value && document.getElementById('recovery-review-archive').disabled"))
    assert execute("return ['wallet-lock','recovery-import','recovery-open','recovery-review-archive','recovery-refund-send','recovery-redeem-send'].every(id=>document.getElementById(id).disabled)")
    log = debug_log.read_bytes()
    assert all(key.encode() not in log for key in (unlock_key,backup_key))
    (out/'recovery-permissions.json').write_text(json.dumps({
        'archive_authenticated':True,'root_authenticated':True,'original_sessions':1,'matching_session':True,
        'permissions':{key:report[key] for key in permissions},
        'browser_download_bytes':len(payload),'browser_download_sha256':sha256(payload).hexdigest(),
    },indent=2)+'\n')

def observe_maker_approvals():
    market = json.loads(Path('/fixture/market.json').read_bytes())
    command('WebDriver:Navigate', {'url':base+'trading.html'})
    fill_public_settings(market['profile_ids']['bitcoin'],market['profile_ids']['purity'])
    execute("document.getElementById('trading-settings').requestSubmit()")
    eventually(lambda: execute("return !!localStorage.getItem('purity-trading-public-v1')"), 'saved regtest settings')
    focus('#wallet-generate')
    keyboard('key','--clearmodifiers','Return')
    focus('#wallet-retained')
    keyboard('key','--clearmodifiers','space')
    eventually(lambda: execute("return !document.getElementById('wallet-create').disabled"), 'wallet create enabled')
    focus('#wallet-create')
    keyboard('key','--clearmodifiers','Return')
    eventually(lambda: execute("return document.getElementById('wallet-status').textContent.includes('Wallet unlocked')"), 'local wallet created')
    focus('#session-create')
    keyboard('key','--clearmodifiers','Return')
    eventually(lambda: execute("return document.getElementById('session-key-status').textContent.includes('Trade key saved and encrypted')"), 'local maker session created')
    for selector,value in (
        ('#balance-bitcoin-profile',json.dumps(market['profiles']['bitcoin'])),
        ('#balance-purity-profile',json.dumps(market['profiles']['purity'])),
        ('#maker-limits',json.dumps(market['limits'])),
        ('#maker-amount','1'),('#maker-min-fill','0.1'),('#maker-price','100000'),
    ):
        fill(selector,value)
    eventually(lambda: execute("return !document.getElementById('maker-create').disabled"), 'maker order button enabled')
    execute("""window.qaMarket = {connections:0,requests:0};
    const open = window.WebSocket;
    window.WebSocket = class extends open { constructor(...args) { window.qaMarket.connections++; super(...args); } };
    const fetcher = window.fetch;
    window.fetch = (...args) => { window.qaMarket.requests++; return fetcher(...args); };""")

    observed=[]
    def open_and_reject(button,title,warning,status):
        focus(button)
        time.sleep(1)
        offset=debug_log.stat().st_size
        start=pcm.stat().st_size//2*2
        keyboard('key','--clearmodifiers','Return')
        eventually(lambda: execute("return document.querySelector('dialog[open]')?.getAttribute('aria-label')===arguments[0]",title),title)
        assert execute("return document.activeElement.tagName==='H2' && document.activeElement.textContent===arguments[0]",title)
        eventually(lambda: find_speech(title,offset),'spoken dialog title')
        time.sleep(3)
        utterance=find_speech(warning,offset)
        stop=pcm.stat().st_size//2*2
        with pcm.open('rb') as audio:
            audio.seek(start)
            samples=array('h')
            samples.frombytes(audio.read(stop-start))
        active=sum(abs(v)>80 for v in samples)
        assert active>1100
        keyboard('key','--clearmodifiers','Tab')
        eventually(lambda: execute("return document.activeElement.textContent==='Decline'"),'first tab reaches decline')
        buttons_focused = []
        for key, expected in [('Shift+Tab','approve'),('Tab','decline'),('Tab','approve'),('Tab','decline')]:
            keyboard('key','--clearmodifiers',key)
            time.sleep(.35)
            actual = execute("""const buttons = document.querySelectorAll('dialog[open] button');
                if (!document.hasFocus()) return 'browser-chrome';
                return document.activeElement===buttons[0]?'decline':document.activeElement===buttons[1]?'approve':'other';""")
            buttons_focused.append({'key':key,'expected':expected,'actual':actual})
            (out/'tab-wrap.json').write_text(json.dumps({'dialog':title,'focus':buttons_focused},indent=2)+'\n')
            assert actual==expected, (title,key,actual,expected)
        keyboard('key','--clearmodifiers','Escape')
        eventually(lambda: execute("""return !document.querySelector('dialog[open]') &&
            document.querySelector(arguments[0])===document.activeElement &&
            document.getElementById('maker-order-status').textContent.includes(arguments[1])""",button,status),'decline returns to initiating control')
        observed.append({'title':title,'warning_marker':warning,'warning_utterance':utterance,
                         'audio_samples':active,'pcm_start_byte':start,'pcm_end_byte':stop,'declined_with_original_focus':True,'tab_wrap':buttons_focused})
        print(title,'warning delivered',utterance is not None,flush=True)

    open_and_reject('#maker-create','Sign limit order','Sign and encrypt your own order only','Declined signing')
    assert execute("return !document.getElementById('maker-order-id').textContent")
    focus('#maker-create')
    keyboard('key','--clearmodifiers','Return')
    eventually(lambda: execute("return document.querySelector('dialog[open]')?.getAttribute('aria-label')==='Sign limit order'"),'fresh signing dialog')
    for _ in range(2): keyboard('key','--clearmodifiers','Tab')
    eventually(lambda: execute("return document.activeElement.textContent==='Sign and save order'"),'local signature button focus')
    keyboard('key','--clearmodifiers','Return')
    eventually(lambda: execute("return /^[0-9a-f]{64}$/.test(document.getElementById('maker-order-id').textContent) && !document.getElementById('maker-publish').disabled"),'one locally signed order')
    before=execute("return document.getElementById('maker-order-id').textContent")
    open_and_reject('#maker-publish','Publish order publicly','The order, identities, price, quantity, and mailbox will be public','Public publication declined')
    assert before==execute("return document.getElementById('maker-order-id').textContent")
    assert execute("return qaMarket.connections===0 && qaMarket.requests===0")
    (out/'approval-observations.json').write_text(json.dumps({
     'cases':observed,'rejected_signing_left_no_order':True,'rejected_publication_preserved_one_local_order':True,
     'fetches':0,'websocket_connections':0,
    },ensure_ascii=False,indent=2)+'\n')
    assert all(case['warning_utterance'] for case in observed), 'Short risk description omitted in dialog opening speech'

def observe_approval_dialogs(fixture):
    command('WebDriver:Navigate', {'url':base+'trading.html'})
    cases = json.loads((Path('/scripts')/fixture).read_bytes())
    if fixture == 'transaction-approvals.json':
        cases = [case for case in cases if case.get('orca')]
    assert cases
    execute("""const trigger=document.createElement('button');
    trigger.id='settlement-approval';
    trigger.textContent='Open local test approval';
    document.body.prepend(trigger);
    const originalFetch=window.fetch, OriginalSocket=window.WebSocket;
    window.qaNetwork={fetches:0,sockets:0};
    window.fetch=(...args)=>{qaNetwork.fetches++;return originalFetch(...args);};
    window.WebSocket=class extends OriginalSocket{constructor(...args){qaNetwork.sockets++;super(...args);}};
    """)
    proofs=[]
    for case in cases:
        execute("""const {module,approve,request}=arguments[0], trigger=document.getElementById('settlement-approval');
        trigger.dataset.ready='false';
        delete trigger.dataset.result;
        import('./dist/'+module+'.js').then(api=>{
            trigger.onclick=async()=>{
                const deadline=String(Math.floor(Date.now()/1000)+90);
                const consent=JSON.parse(JSON.stringify(request).replaceAll('DEADLINE',deadline));
                trigger.dataset.result=String(await api[approve](consent,new AbortController().signal));
            };
            trigger.dataset.ready='true';
        });""",case)
        eventually(lambda: execute("return document.getElementById('settlement-approval').dataset.ready==='true'"),case['module'])
        focus('#settlement-approval')
        time.sleep(.8)
        log_start=debug_log.stat().st_size
        start=pcm.stat().st_size//2*2
        keyboard('key','--clearmodifiers','Return')
        eventually(lambda: execute("return document.activeElement.tagName==='H2' && document.activeElement.textContent===arguments[0]",case['title']),case['title'])
        eventually(lambda: find_speech(case['title'],log_start),'spoken approval title')
        time.sleep(5)
        announcement=find_speech(case['warning'],log_start)
        stop=pcm.stat().st_size//2*2
        with pcm.open('rb') as recording:
            recording.seek(start)
            samples=array('h')
            samples.frombytes(recording.read(stop-start))
        active=sum(abs(sample)>80 for sample in samples)
        assert active>1100
        first = 'summary' if case.get('details') else 'refuse'
        steps = [('Shift+Tab','approve'),('Tab',first)]
        if case.get('details'):
            steps += [('space','summary'),('Tab','refuse')]
        steps += [('Tab','approve'),('Tab',first)]
        for key,target in steps:
            keyboard('key','--clearmodifiers',key)
            eventually(lambda: execute("""const d=document.querySelector('dialog[open]'),buttons=d.querySelectorAll('button');
                const targets={summary:d.querySelector('summary'),refuse:buttons[0],approve:buttons[1]};
                return document.hasFocus() && document.activeElement===targets[arguments[0]];""",target),key)
            if key == 'space':
                assert execute("return document.querySelector('dialog details').open")
        keyboard('key','--clearmodifiers','Escape')
        eventually(lambda: execute("""const trigger=document.getElementById('settlement-approval');
            return !document.querySelector('dialog[open]') && document.activeElement===trigger && trigger.dataset.result==='false';"""),'refusal restored trigger focus')
        proofs.append({'title':case['title'],'warning':case['warning'],'announcement':announcement,'active_audio_samples':active,
                       'pcm_start_byte':start,'pcm_end_byte':stop,'keyboard_wrap':True,'refused_and_refocused':True})
        print(case['title'], 'warning delivered', announcement is not None, flush=True)
    network=execute("return qaNetwork")
    assert network=={'fetches':0,'sockets':0},network
    (out/(fixture.removesuffix('.json')+'-observations.json')).write_text(json.dumps({'dialogs':proofs,'post_navigation_network':network},ensure_ascii=False,indent=2)+'\n')
    assert all(row['announcement'] for row in proofs), 'Financial risk missing from the initial Orca utterance'

session = command('WebDriver:NewSession', {})
(out/'browser-session.json').write_text(json.dumps({'browserVersion':session['capabilities']['browserVersion'],
                                                     'platformName':session['capabilities']['platformName']})+'\n')
command('WebDriver:Navigate', {'url':base})
eventually(lambda: execute("return !document.getElementById('verify').disabled"), 'Wasm lab loaded')
window = subprocess.check_output(['xdotool','search','--sync','--onlyvisible','--class','firefox'], timeout=20,text=True).splitlines()[0]
keyboard('windowactivate','--sync',window)
flow = os.environ.get('PURITY_ORCA_FLOW')
if flow in ('recovery','maker','settlement','transaction-approvals'):
    if flow == 'recovery':
        observe_recovery()
    elif flow == 'maker':
        observe_maker_approvals()
    else:
        observe_approval_dialogs(flow+'.json')
    command('WebDriver:DeleteSession', {})
    connection.close()
    raise SystemExit
focus('nav a')
speak_action('enter trading with Return', 'Trading and recovery',
             lambda: keyboard('key','--clearmodifiers','Return'),
             lambda: execute("return location.pathname.endsWith('/trading.html') && !!document.querySelector('#trading-settings button')"))
focus('nav a')
sequence = ['trading-relays', 'bitcoin-chain', 'purity-chain', 'bitcoin-profile', 'purity-profile', 'submit']
active = "return document.activeElement.id || (document.activeElement.matches('#trading-settings button') ? 'submit' : document.activeElement.textContent.trim())"
for expected in sequence:
    keyboard('key','--clearmodifiers','Tab')
    eventually(lambda: execute(active)==expected, 'keyboard focus '+expected)
    time.sleep(.35)
    assert execute(active)==expected
assert execute("""const form = document.getElementById('trading-settings');
    document.body.dataset.invalidField = '';
    form.addEventListener('invalid', event => {
        if (!document.body.dataset.invalidField) document.body.dataset.invalidField = event.target.id;
    }, {capture:true});
    return Array.from(form.elements).slice(0, 5).every(field=>!field.value);""")
speak_action('activate empty settings form with Return', 'Relay Address (one per line)',
             lambda: keyboard('key','--clearmodifiers','Return'),
             lambda: execute("return document.body.dataset.invalidField==='trading-relays'"))
after_announcement = execute(active)
assert execute("return localStorage.getItem('purity-trading-public-v1') === null")
keyboard('key','--clearmodifiers','Escape')
after_dismissal = execute(active)
keyboard('type','--clearmodifiers','--','ws://127.0.0.1:19991/ws')
typed_value = execute("return document.getElementById('trading-relays').value")
(out/'empty-form-keyboard.json').write_text(json.dumps({
    'tab_sequence':sequence, 'focus_after_announcement':after_announcement,
    'focus_after_dismissal':after_dismissal, 'typed_value_reaches_relay_field':typed_value=='ws://127.0.0.1:19991/ws',
    'public_settings_not_saved':True,
}, ensure_ascii=False,indent=2)+'\n')
assert after_announcement==after_dismissal=='trading-relays' and typed_value=='ws://127.0.0.1:19991/ws'
fill_public_settings()
focus('#trading-settings button')
speak_action('save public settings', 'Public Settings Saved',
             lambda: keyboard('key','--clearmodifiers','Return'),
             lambda: execute("return document.querySelector('#setup-status').textContent.includes('Service verification and trading authorization are still pending') && localStorage.getItem('purity-trading-public-v1') !== null"))
focus('#backup-restore-close')
speak_action('close empty recovery backup','Backup closed',
             lambda: keyboard('key','--clearmodifiers','Return'),
             lambda: execute("return document.querySelector('#backup-restore-status').textContent.includes('Fund operations are unauthorized')"))
assert confirmations() == [True,True,True]
(out/'disabled.json').write_text(json.dumps({'wallet-lock':True,'backup-restore-open':True,'recovery-open':True})+'\n')
focus('nav a')
speak_action('return to laboratory', 'Protocol lab',
             lambda: keyboard('key','--clearmodifiers','Return'),
             lambda: execute("return location.pathname.endsWith('/index.html') && !document.getElementById('verify').disabled"))
command('WebDriver:DeleteSession', {})
connection.close()
