#!/usr/bin/env python3
import argparse,fcntl,json,os,re,stat,sys
UUID4=re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
def open_chain(value,directory=False):
    if not os.path.isabs(value):raise RuntimeError("absolute path required")
    parts=value.split('/')[1:];fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY)
    try:
        for index,name in enumerate(parts):
            if name in ('','.', '..'):raise RuntimeError("unsafe path")
            final=index==len(parts)-1;nxt=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|(os.O_DIRECTORY if not final or directory else getattr(os,'O_NONBLOCK',0)),dir_fd=fd)
            if final and not directory and not stat.S_ISREG(os.fstat(nxt).st_mode):os.close(nxt);raise RuntimeError('regular file required')
            os.close(fd);fd=nxt
        return fd
    except BaseException:os.close(fd);raise
def read_all(fd,limit):
    os.lseek(fd,0,0);out=bytearray()
    while True:
        chunk=os.read(fd,min(65536,limit+1-len(out)))
        if not chunk:break
        out.extend(chunk)
        if len(out)>limit:raise RuntimeError("file too large")
    os.lseek(fd,0,0);return bytes(out)
def acquire(lease_path,db_path):
    if not os.path.isabs(db_path):raise RuntimeError('absolute db path required')
    lease=open_chain(lease_path);db_parent=open_chain(os.path.dirname(db_path),True);db_name=os.path.basename(db_path)
    try:
        if not stat.S_ISREG(os.fstat(lease).st_mode):raise RuntimeError('regular lease required')
        lease_id=read_all(lease,128).decode().strip();
        if not UUID4.fullmatch(lease_id):raise RuntimeError('invalid lease id')
        fcntl.flock(lease,fcntl.LOCK_SH|fcntl.LOCK_NB);bootfd=open_chain('/proc/sys/kernel/random/boot_id')
        try:boot=read_all(bootfd,128).decode().strip()
        finally:os.close(bootfd)
        try:db=os.open(db_name,os.O_RDONLY|os.O_NOFOLLOW|getattr(os,'O_NONBLOCK',0),dir_fd=db_parent)
        except FileNotFoundError:db=None
        if db is not None and not stat.S_ISREG(os.fstat(db).st_mode):raise RuntimeError('regular database required')
        ls,ps=os.fstat(lease),os.fstat(db_parent);ds=os.fstat(db) if db is not None else None
        evidence={'lease_id':lease_id,'boot_id':boot,'lease_dev':ls.st_dev,'lease_ino':ls.st_ino,'db_parent_dev':ps.st_dev,'db_parent_ino':ps.st_ino,'db_name':db_name,'db_existed':db is not None,'db_dev':ds.st_dev if ds else None,'db_ino':ds.st_ino if ds else None}
        if db is not None:os.close(db)
        return lease,db_parent,evidence
    except BaseException:os.close(db_parent);os.close(lease);raise
def verify_inherited(lease_path,db_path):
    try:lease_fd=int(os.environ['LIFE_PLANNER_WRITER_LEASE_FD']);parent_fd=int(os.environ['LIFE_PLANNER_DB_PARENT_FD']);evidence=json.loads(os.environ['LIFE_PLANNER_WRITER_LEASE_EVIDENCE'])
    except Exception as error:raise RuntimeError('invalid inherited lease environment') from error
    if lease_fd<3 or parent_fd<3 or evidence.get('db_name')!=os.path.basename(db_path):raise RuntimeError('invalid inherited lease evidence')
    ls,ps=os.fstat(lease_fd),os.fstat(parent_fd)
    if (ls.st_dev,ls.st_ino)!=(evidence.get('lease_dev'),evidence.get('lease_ino')) or not stat.S_ISREG(ls.st_mode):raise RuntimeError('inherited lease identity mismatch')
    if (ps.st_dev,ps.st_ino)!=(evidence.get('db_parent_dev'),evidence.get('db_parent_ino')) or not stat.S_ISDIR(ps.st_mode):raise RuntimeError('inherited db parent mismatch')
    ambient_parent=open_chain(os.path.dirname(db_path),True)
    try:
        current_parent=os.fstat(ambient_parent)
        if (current_parent.st_dev,current_parent.st_ino)!=(ps.st_dev,ps.st_ino):raise RuntimeError('db parent path changed')
    finally:os.close(ambient_parent)
    try:db=os.open(evidence['db_name'],os.O_RDONLY|os.O_NOFOLLOW|getattr(os,'O_NONBLOCK',0),dir_fd=parent_fd)
    except FileNotFoundError:
        if evidence.get('db_existed'):raise RuntimeError('database disappeared before startup')
    else:
        try:
            ds=os.fstat(db)
            if not evidence.get('db_existed') or not stat.S_ISREG(ds.st_mode) or (ds.st_dev,ds.st_ino)!=(evidence.get('db_dev'),evidence.get('db_ino')):raise RuntimeError('database changed before startup')
        finally:os.close(db)
    if read_all(lease_fd,128).decode().strip()!=evidence.get('lease_id') or not UUID4.fullmatch(evidence.get('lease_id','')):raise RuntimeError('inherited lease content mismatch')
    opened=open_chain(lease_path)
    try:
        current=os.fstat(opened)
        if (current.st_dev,current.st_ino)!=(ls.st_dev,ls.st_ino):raise RuntimeError('lease path changed')
        try:fcntl.flock(opened,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:pass
        else:raise RuntimeError('inherited lease is not held')
    finally:os.close(opened)
def main():
    parser=argparse.ArgumentParser();sub=parser.add_subparsers(dest='command',required=True)
    for name in ('exec','hold','verify'):
        child=sub.add_parser(name);child.add_argument('--lease',required=True);child.add_argument('--db',required=True)
        if name=='exec':child.add_argument('argv',nargs=argparse.REMAINDER)
    a=parser.parse_args()
    if a.command=='verify':verify_inherited(a.lease,a.db);return
    lease,parent,evidence=acquire(a.lease,a.db)
    if a.command=='hold':
        print(json.dumps(evidence,sort_keys=True),flush=True)
        try:
            while sys.stdin.buffer.read(65536):pass
        finally:os.close(parent);os.close(lease)
        return
    argv=list(a.argv);argv=argv[1:] if argv[:1]==['--'] else argv
    if not argv:raise RuntimeError('exec command required')
    os.set_inheritable(lease,True);os.set_inheritable(parent,True);environment=dict(os.environ);environment.update({'LIFE_PLANNER_WRITER_LEASE_HELD':'1','LIFE_PLANNER_WRITER_LEASE_FD':str(lease),'LIFE_PLANNER_DB_PARENT_FD':str(parent),'LIFE_PLANNER_WRITER_LEASE_EVIDENCE':json.dumps(evidence,sort_keys=True,separators=(',',':'))})
    os.execvpe(argv[0],argv,environment)
if __name__=='__main__':main()
