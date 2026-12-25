# -*- coding: utf-8 -*-
"""开发测试用 tkinter 启动器：仿最初的 Python 启动器，但静态目录是 根/web。

云存档只在内存里模拟（dev 用途）；/api/config 与正式启动器同结构（rev / examMode / examOn），
配合前端配置轮询，面板里改设置后已打开的页面会自动生效，不用手动刷新。
正式发布请用 buildAPE.bat + pack.bat 出的单个 fat APE。
"""
import os, json, threading, urllib.parse, webbrowser, mimetypes, re
import tkinter as tk
from tkinter import ttk, scrolledtext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT=os.path.dirname(os.path.abspath(__file__))
WEB=os.path.join(ROOT,'web')
CFG={'port':8000,'audio':False,'exam':False,'speed':None}
CFG_LOCK=threading.Lock()
REV=0
SLOTS={}   # slot -> 完整存档对象
SD={}      # 文件名 -> 内容
GTA={}     # slot -> GTA67 存档数据
SERVER=None
GUI=None

def safe_slot(s):
    return bool(s) and len(s)<=40 and bool(re.fullmatch(r'[0-9A-Za-z_\-\u4e00-\u9fff]+',s))
def safe_sd(n):
    return bool(n) and len(n)<=80 and '..' not in n and bool(re.fullmatch(r'[0-9A-Za-z_\-.\u4e00-\u9fff]+',n)) and n.lower().endswith(('.txt','.html','.htm'))
def bump():
    global REV
    with CFG_LOCK: REV+=1; return REV
def config_snapshot():
    with CFG_LOCK:
        return {'ok':True,'rev':REV,'minSec':CFG['speed'],'audio':CFG['audio'],
                'exam':CFG['exam'],'examMode':CFG['exam'],'examOn':CFG['exam']}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,fmt,*args):
        GUI and GUI.log('   '+fmt%args)
    def _send(self,obj,code=200,ctype='application/json; charset=utf-8'):
        b=json.dumps(obj,ensure_ascii=False).encode('utf-8') if not isinstance(obj,bytes) else obj
        self.send_response(code);self.send_header('Content-Type',ctype)
        self.send_header('Content-Length',str(len(b)));self.send_header('Cache-Control','no-store');self.end_headers()
        if self.command!='HEAD': self.wfile.write(b)
    def _fail(self,msg,code=400): self._send({'ok':False,'err':msg},code)
    def _body(self):
        n=int(self.headers.get('Content-Length','0') or 0)
        try: return json.loads(self.rfile.read(n).decode('utf-8')) if n else {}
        except Exception: return {}
    def do_HEAD(self): self.do_GET()
    def do_GET(self):
        u=urllib.parse.urlparse(self.path);p=u.path;q=urllib.parse.parse_qs(u.query)
        g=lambda k:(q.get(k) or [''])[0]
        if p=='/api/ping': return self._send({'ok':True,'ip':'127.0.0.1','mode':'cloud'})
        if p=='/api/config': return self._send(config_snapshot())
        if p=='/api/slots':
            arr=[]
            for slot,o in SLOTS.items():
                d=o.get('data',{}); arr.append({'slot':slot,'savedAt':d.get('savedAt',''),'classNo':d.get('classNo',1)})
            return self._send({'ok':True,'ip':'127.0.0.1','slots':arr})
        if p=='/api/load':
            s=g('slot')
            if not safe_slot(s): return self._fail('存档名不合法')
            if s not in SLOTS: return self._fail('存档不存在',404)
            return self._send({'ok':True,'data':SLOTS[s]})
        if p=='/api/delete':
            s=g('slot')
            if not safe_slot(s): return self._fail('存档名不合法')
            SLOTS.pop(s,None); GTA.pop(s,None); return self._send({'ok':True})
        if p=='/api/gta/load':
            s=g('slot')
            if not safe_slot(s): return self._fail('存档名不合法')
            return self._send({'ok':True,'data':GTA.get(s)})
        if p=='/api/sd/list':
            fs=[{'name':k,'size':len(v.encode('utf-8'))} for k,v in SD.items()]
            return self._send({'ok':True,'files':fs,'used':sum(x['size'] for x in fs),'cap':64*1024**3})
        if p=='/api/sd/read':
            n=g('name')
            if not safe_sd(n): return self._fail('文件名不合法')
            if n not in SD: return self._fail('文件不存在',404)
            return self._send({'ok':True,'content':SD[n]})
        if p=='/api/sd/delete':
            n=g('name')
            if not safe_sd(n): return self._fail('文件名不合法')
            SD.pop(n,None); return self._send({'ok':True})
        if p.startswith('/api/'): return self._fail('not found',404)
        if p=='/favicon.ico': self.send_response(204);self.end_headers();return
        rel=urllib.parse.unquote(p).lstrip('/') or 'index.html'
        if '..' in rel or rel.startswith('\\') or '\\' in rel or ':' in rel or 'cloud_saves' in rel: return self._fail('not found',404)
        fp=os.path.join(WEB,rel)
        if not os.path.isfile(fp): return self._fail('not found',404)
        ct=mimetypes.guess_type(fp)[0] or 'application/octet-stream'
        if ct.startswith('text/') or ct in ('application/javascript','application/json'): ct+='; charset=utf-8'
        with open(fp,'rb') as f:b=f.read()
        self.send_response(200);self.send_header('Content-Type',ct);self.send_header('Content-Length',str(len(b)))
        self.send_header('Cache-Control','no-store');self.end_headers()
        if self.command!='HEAD': self.wfile.write(b)
    def do_POST(self):
        u=urllib.parse.urlparse(self.path);p=u.path;b=self._body()
        if p=='/api/save':
            s=b.get('slot','')
            if not safe_slot(s): return self._fail('存档名不合法')
            SLOTS[s]={'slot':s,'ip':'127.0.0.1','data':b.get('data',{})};return self._send({'ok':True})
        if p=='/api/gta/save':
            s=b.get('slot','')
            if not safe_slot(s): return self._fail('存档名不合法')
            GTA[s]=b.get('data',{});return self._send({'ok':True})
        if p=='/api/sd/write':
            n=b.get('name','');c=b.get('content','')
            if not safe_sd(n): return self._fail('只支持 .txt / .html 文件名')
            SD[n]=c;return self._send({'ok':True})
        return self._fail('not found',404)

class App:
    def __init__(self):
        self.win=tk.Tk();self.win.title('舟土豆的英语课 · 开发测试启动器');self.win.geometry('760x560')
        f=ttk.Frame(self.win,padding=10);f.pack(fill='x')
        ttk.Label(f,text='端口:').grid(row=0,column=0,sticky='w');self.port=ttk.Entry(f,width=8);self.port.insert(0,'8000');self.port.grid(row=0,column=1)
        self.audio=tk.BooleanVar();self.exam=tk.BooleanVar();self.sp=tk.BooleanVar()
        ttk.Checkbutton(f,text='开启配音',variable=self.audio,command=self.apply_settings).grid(row=0,column=2)
        ttk.Checkbutton(f,text='开启考试',variable=self.exam,command=self.apply_settings).grid(row=0,column=3)
        ttk.Checkbutton(f,text='测试加速',variable=self.sp,command=self.apply_settings).grid(row=1,column=0,sticky='w')
        self.spsecVar=tk.StringVar(value='0.1')
        self.spsec=ttk.Entry(f,width=8,textvariable=self.spsecVar);self.spsec.grid(row=1,column=1)
        ttk.Label(f,text='秒/游戏分钟').grid(row=1,column=2,sticky='w')
        self.spsecVar.trace_add('write',self.apply_settings)
        ttk.Button(f,text='▶ 启动',command=self.start).grid(row=2,column=0,pady=6)
        ttk.Button(f,text='⏹ 停止',command=self.stop).grid(row=2,column=1)
        ttk.Button(f,text='🌐 打开浏览器',command=lambda:webbrowser.open('http://localhost:%d/'%CFG['port'])).grid(row=2,column=2)
        self.status=ttk.Label(f,text='○ 已停止');self.status.grid(row=2,column=3)
        self.logbox=scrolledtext.ScrolledText(self.win,height=24,state='disabled');self.logbox.pack(fill='both',expand=True,padx=10,pady=6)
        self.log('📚 开发测试启动器：静态目录 根/web，云存档仅在内存里模拟（dev）。')
        self.log('   设置项与正式启动器一致，运行中改动会热更新到已打开的页面（rev 版本号 + 前端轮询）。')
        self.log('   正式发布请用 buildAPE.bat + pack.bat 生成单个 fat APE。')
    def log(self,s):
        self.logbox.configure(state='normal');self.logbox.insert('end',s+'\n');self.logbox.see('end');self.logbox.configure(state='disabled')
    def apply_settings(self,*a):
        global REV
        try: sp=float(self.spsecVar.get() or 0.1) if self.sp.get() else None
        except Exception: return
        if sp is not None: sp=max(0.05,min(60.0,sp))
        d={'audio':bool(self.audio.get()),'exam':bool(self.exam.get()),'speed':sp}
        with CFG_LOCK:
            changed=any(CFG[k]!=d[k] for k in d)
            CFG.update(d)
            if changed: REV+=1
            rev=REV
        if changed:
            self.log('⚙️ 设置已热更新（rev=%d）：配音 %s · 考试 %s · 加速 %s'%(rev,d['audio'],d['exam'],d['speed']))
    def start(self):
        global SERVER
        if SERVER: return
        try: CFG['port']=max(1,min(65535,int(self.port.get())))
        except Exception: CFG['port']=8000
        self.apply_settings()
        rev=bump()
        try:
            SERVER=ThreadingHTTPServer(('0.0.0.0',CFG['port']),Handler);SERVER.daemon_threads=True
            threading.Thread(target=SERVER.serve_forever,daemon=True).start()
        except Exception as e: self.log('❌ 启动失败：'+str(e));return
        self.port.configure(state='disabled')
        self.status.configure(text='● 运行中');self.log('🚀 http://localhost:%d/  配音:%s 考试:%s 加速:%s  rev:%d'%(CFG['port'],CFG['audio'],CFG['exam'],CFG['speed'],rev))
        webbrowser.open('http://localhost:%d/'%CFG['port'])
    def stop(self):
        global SERVER
        if SERVER: SERVER.shutdown();SERVER.server_close();SERVER=None
        self.port.configure(state='normal')
        self.status.configure(text='○ 已停止');self.log('🛑 服务已停止')
    def run(self): self.win.mainloop()

if __name__=='__main__': GUI=App();GUI.run()
