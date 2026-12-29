#!/usr/bin/env python3
import argparse,fcntl,hashlib,json,os,re,sqlite3,stat,subprocess,sys
NOFOLLOW=os.O_NOFOLLOW; DIRECTORY=os.O_DIRECTORY;NONBLOCK=getattr(os,'O_NONBLOCK',0);METRICS={'upload_source_bytes':0,'snapshot_source_bytes':0,'tree_snapshot_calls':0,'directory_fsyncs':0,'guard_calls':0}
def die(message): raise RuntimeError(message)
def read_all(fd,limit=64*1024*1024):
    os.lseek(fd,0,0);out=bytearray()
    while True:
        chunk=os.read(fd,min(1024*1024,limit+1-len(out)))
        if not chunk:break
        out.extend(chunk)
        if len(out)>limit:die('file too large')
    os.lseek(fd,0,0);return bytes(out)
def write_all(fd,data):
    view=memoryview(data)
    while view:
        written=os.write(fd,view)
        if written<=0:die('short write')
        view=view[written:]
def copy_fd(src,dst,guard=lambda:None):
    expected=identity(src,True);offset=0;copied=hashlib.sha256()
    while True:
        chunk=os.pread(src,1024*1024,offset)
        if not chunk:break
        write_all(dst,chunk);copied.update(chunk);offset+=len(chunk);guard()
    guard();os.fsync(dst)
    if offset!=expected[3] or os.fstat(dst).st_size!=offset or copied.hexdigest()!=expected[6] or identity(src,True)!=expected:die('source changed during descriptor copy')
def parts(value):
    if not os.path.isabs(value):die("absolute path required")
    out=value.split('/')[1:]
    if not out or any(x in ('','.', '..') for x in out):die("unsafe path")
    return out
def open_chain(value,directory=False):
    bound=re.fullmatch(r'/proc/self/fd/([0-9]+)(?:/(.*))?',value)
    if bound:
        inherited=int(bound.group(1))
        if inherited<3 or not stat.S_ISDIR(os.fstat(inherited).st_mode):die('invalid retained directory descriptor')
        fd=os.dup(inherited);names=[] if bound.group(2) is None else bound.group(2).split('/')
        if not names:
            if not directory:os.close(fd);die('regular file required')
            return fd
        if any(name in ('','.', '..') or '\0' in name for name in names):os.close(fd);die('unsafe retained path')
    else:
        fd=os.open('/',os.O_RDONLY|DIRECTORY);names=parts(value)
    try:
        for i,name in enumerate(names):
            final=i==len(names)-1;flags=os.O_RDONLY|NOFOLLOW|(DIRECTORY if not final or directory else NONBLOCK)
            nxt=os.open(name,flags,dir_fd=fd)
            if final and not directory and not stat.S_ISREG(os.fstat(nxt).st_mode):os.close(nxt);die('regular file required')
            os.close(fd);fd=nxt
        return fd
    except: os.close(fd);raise
def open_relative(root,relative,directory=False):
    if relative.startswith('/') or any(x in ('','.', '..') for x in relative.split('/')):die("unsafe relative path")
    fd=os.dup(root)
    try:
        names=relative.split('/')
        for i,name in enumerate(names):
            final=i==len(names)-1;flags=os.O_RDONLY|NOFOLLOW|(DIRECTORY if not final or directory else NONBLOCK)
            nxt=os.open(name,flags,dir_fd=fd)
            if final and not directory and not stat.S_ISREG(os.fstat(nxt).st_mode):os.close(nxt);die('regular file required')
            os.close(fd);fd=nxt
        return fd
    except:os.close(fd);raise
def identity(fd,content=False):
    s=os.fstat(fd);h=hashlib.sha256(read_all(fd)).hexdigest() if content and stat.S_ISREG(s.st_mode) else None
    return(s.st_dev,s.st_ino,s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns,h)
def directory_state(fd):
    s=os.fstat(fd)
    if not stat.S_ISDIR(s.st_mode):die('directory required')
    return(s.st_dev,s.st_ino,s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns,tuple(sorted(os.listdir(fd))))
def reopen_same(path,expected,directory=False,content=False,metadata=False):
    fd=open_chain(path,directory)
    try:
        actual=identity(fd,content)
        if (actual if content else actual[:6] if metadata else actual[:3])!=(expected if content else expected[:6] if metadata else expected[:3]):die("path identity changed")
    finally:os.close(fd)
def marker(rootfd,name,expected):
    fd=open_regular_at(rootfd,name)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode) or read_all(fd,4096)!=expected.encode():die("marker invalid")
        return identity(fd,True)
    finally:os.close(fd)
def ensure_narrow(path,workspace,operations_root):
    real=os.path.realpath(path);operations=os.path.realpath(operations_root);blocked=('/', '/tmp','/private/tmp',workspace,os.path.dirname(workspace))
    if real in blocked or operations in blocked or real.startswith(workspace+'/') or workspace.startswith(real+'/'):die("broad/workspace root")
    if os.path.dirname(real)!=operations:die('managed root must be a direct child of operations root')
    operations_fd=open_chain(operations_root,True)
    try:marker(operations_fd,'.life-planner-operations-root','life-planner-operations-root-v1\n')
    finally:os.close(operations_fd)
def overlaps(left,right):
    left,right=os.path.realpath(left),os.path.realpath(right)
    return os.path.commonpath([left,right]) in (left,right)
def open_regular_at(parent,name,flags=os.O_RDONLY,mode=0o600):
    fd=os.open(name,flags|NOFOLLOW|NONBLOCK,mode,dir_fd=parent)
    if not stat.S_ISREG(os.fstat(fd).st_mode):os.close(fd);die('regular file required')
    return fd
def walk(fd,prefix=''):
    for name in sorted(os.listdir(fd)):
        st=os.stat(name,dir_fd=fd,follow_symlinks=False);rel=f"{prefix}/{name}" if prefix else name
        if stat.S_ISLNK(st.st_mode):die("symlink in tree")
        if stat.S_ISDIR(st.st_mode):
            child=os.open(name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=fd)
            try:yield from walk(child,rel)
            finally:os.close(child)
        elif stat.S_ISREG(st.st_mode):yield rel,st
        else:die("special file in tree")
def copy_tree(src,dst,guard=lambda:None,expected=None,prefix=''):
    expected=expected or {}
    for name in sorted(os.listdir(src)):
        st=os.stat(name,dir_fd=src,follow_symlinks=False);rel=f"{prefix}/{name}" if prefix else name
        if stat.S_ISLNK(st.st_mode):die("symlink in tree")
        if stat.S_ISDIR(st.st_mode):
            os.mkdir(name,0o700,dir_fd=dst);a=os.open(name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=src);b=os.open(name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=dst)
            try:
                opened=os.fstat(a);wanted=expected.get(('directory',rel))
                if wanted is None or (opened.st_dev,opened.st_ino,opened.st_mode,opened.st_size,opened.st_mtime_ns,opened.st_ctime_ns)!=wanted:die('directory changed before copy')
                guard();copy_tree(a,b,guard,expected,rel);os.fsync(b);METRICS['directory_fsyncs']+=1
                closed=os.fstat(a)
                if (closed.st_dev,closed.st_ino,closed.st_mode,closed.st_size,closed.st_mtime_ns,closed.st_ctime_ns)!=wanted:die('directory changed during copy')
            finally:os.close(a);os.close(b)
        elif stat.S_ISREG(st.st_mode):
            a=open_regular_at(src,name);b=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=dst)
            try:
                opened=os.fstat(a);wanted=expected.get(('file',rel))
                if wanted is None or (opened.st_dev,opened.st_ino,opened.st_mode,opened.st_size,opened.st_mtime_ns,opened.st_ctime_ns)!=wanted[:6]:die('file changed before copy')
                digest=hashlib.sha256()
                while True:
                    chunk=os.read(a,1024*1024)
                    if not chunk:break
                    digest.update(chunk);METRICS['upload_source_bytes']+=len(chunk);write_all(b,chunk);guard()
                os.fsync(b)
                closed=os.fstat(a)
                if (closed.st_dev,closed.st_ino,closed.st_mode,closed.st_size,closed.st_mtime_ns,closed.st_ctime_ns)!=wanted[:6] or digest.hexdigest()!=wanted[6]:die('file changed during copy')
            finally:os.close(a);os.close(b)
        else:die("special file")
    os.fsync(dst);METRICS['directory_fsyncs']+=1
def hash_files(fd):
    rows=[]
    for rel,_ in walk(fd):
        f=open_relative(fd,rel);h=hashlib.sha256()
        try:
            while True:
                chunk=os.read(f,1024*1024)
                if not chunk:break
                h.update(chunk)
        finally:os.close(f)
        rows.append((rel,h.hexdigest()))
    return rows
def tree_paths(fd):
    directories=[];files=[]
    def visit(parent,prefix=''):
        for name in sorted(os.listdir(parent)):
            st=os.stat(name,dir_fd=parent,follow_symlinks=False);rel=f"{prefix}/{name}" if prefix else name
            if stat.S_ISLNK(st.st_mode):die('symlink in tree')
            if stat.S_ISDIR(st.st_mode):
                directories.append(rel);child=os.open(name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=parent)
                try:visit(child,rel)
                finally:os.close(child)
            elif stat.S_ISREG(st.st_mode):files.append(rel)
            else:die('special file in tree')
    visit(fd);return tuple(directories),tuple(files)
def tree_snapshot(fd):
    METRICS['tree_snapshot_calls']+=1;rows=[]
    def visit(parent,prefix=''):
        for name in sorted(os.listdir(parent)):
            listed=os.stat(name,dir_fd=parent,follow_symlinks=False);rel=f"{prefix}/{name}" if prefix else name
            if stat.S_ISLNK(listed.st_mode):die('symlink in tree')
            if stat.S_ISDIR(listed.st_mode):
                child=os.open(name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=parent)
                try:
                    before=os.fstat(child);row=(before.st_dev,before.st_ino,before.st_mode,before.st_size,before.st_mtime_ns,before.st_ctime_ns);rows.append(('directory',rel,*row));visit(child,rel)
                    after=os.fstat(child)
                    if (after.st_dev,after.st_ino,after.st_mode,after.st_size,after.st_mtime_ns,after.st_ctime_ns)!=row:die('directory changed during snapshot')
                finally:os.close(child)
            elif stat.S_ISREG(listed.st_mode):
                item=open_regular_at(parent,name);h=hashlib.sha256()
                try:
                    before=os.fstat(item)
                    while True:
                        chunk=os.read(item,1024*1024)
                        if not chunk:break
                        METRICS['snapshot_source_bytes']+=len(chunk);h.update(chunk)
                    after=os.fstat(item);row=(before.st_dev,before.st_ino,before.st_mode,before.st_size,before.st_mtime_ns,before.st_ctime_ns)
                    if (after.st_dev,after.st_ino,after.st_mode,after.st_size,after.st_mtime_ns,after.st_ctime_ns)!=row:die('file changed during snapshot')
                    rows.append(('file',rel,*row,h.hexdigest()))
                finally:os.close(item)
            else:die('special file in tree')
    visit(fd)
    return rows
def write_exclusive(fd,name,data):
    out=os.open(name,os.O_RDWR|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=fd)
    try:write_all(out,data);os.fsync(out);return identity(out,True)
    finally:os.close(out)
def run_probe(dbfd,keyfd):
    result=subprocess.run(['node','scripts/life-planner/probe-subscription.js',f'/proc/self/fd/{dbfd}',f'/proc/self/fd/{keyfd}'],pass_fds=(dbfd,keyfd),capture_output=True,text=True)
    value=result.stdout.strip()
    if result.returncode or value not in ('decrypted-active-subscription','zero-active-subscriptions'):die("subscription decrypt probe failed")
    return value
def run_caldav_probe(dbfd,keyfd):
    result=subprocess.run(['node','scripts/life-planner/probe-caldav.js',f'/proc/self/fd/{dbfd}',f'/proc/self/fd/{keyfd}'],pass_fds=(dbfd,keyfd),capture_output=True,text=True)
    value=result.stdout.strip()
    if result.returncode or value not in ('decrypted-caldav-credential','zero-caldav-credentials'):die('CalDAV decrypt probe failed')
    return value
def sqlite_backup_fd(source_fd,destination_parent,destination_name,destination_fd,guard):
    source=sqlite3.connect(f'file:/proc/self/fd/{source_fd}?mode=ro&immutable=1',uri=True)
    destination_id=identity(destination_fd)
    def destination_same():
        reopened=open_regular_at(destination_parent,destination_name)
        try:
            if identity(reopened)[:3]!=destination_id[:3]:die('relative identity changed')
        finally:os.close(reopened)
    destination_same()
    destination=sqlite3.connect(f'file:/proc/self/fd/{destination_parent}/{destination_name}?mode=rw',uri=True)
    def guarded():
        destination_same();guard()
    try:
        destination.execute('PRAGMA journal_mode=OFF');destination.execute('PRAGMA synchronous=FULL')
        guarded();source.backup(destination,pages=256,progress=lambda _status,_remaining,_total:guarded());destination.commit();guarded()
        mode=destination.execute('PRAGMA journal_mode=DELETE').fetchone()
        if not mode or mode[0].lower()!='delete':die('SQLite backup journal normalization failed')
        destination.commit();guarded()
        if destination.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:die('SQLite backup integrity failed')
    finally:destination.close();source.close()
    os.fsync(destination_fd)
    destination_same()
    for suffix in ('-wal','-shm'):
        try:os.stat(destination_name+suffix,dir_fd=destination_parent,follow_symlinks=False)
        except FileNotFoundError:continue
        die('SQLite backup retained a transient sidecar')

def unlink_same(parent,name,expected):
    try:fd=open_regular_at(parent,name)
    except FileNotFoundError:return
    try:
        if identity(fd,True)!=expected:die('publication marker identity changed')
        os.unlink(name,dir_fd=parent);os.fsync(parent);METRICS['directory_fsyncs']+=1
    finally:os.close(fd)
def race(stage,paths):
    if os.environ.get('NODE_ENV')!='test' or os.environ.get('LIFE_PLANNER_TEST_RACE')!=stage:return
    if stage=='nested-upload':os.symlink('/tmp/attacker',os.path.join(paths['uploads'],'attacker-link'));return
    if stage=='wal-race':
        with open(paths['db']+'-wal','wb') as handle:handle.write(b'attacker-wal')
        return
    base=stage.replace('-same-content','').replace('-swap-back','').removeprefix('checkpoint-');target=paths['file'] if base=='file' else paths[base]
    held=target+'.validated-original';os.rename(target,held)
    directory=base in ('root','uploads','target','copy')
    if directory:os.mkdir(target)
    else:
        original=os.open(held,os.O_RDONLY|NOFOLLOW)
        try:data=read_all(original) if stage=='marker-same-content' else b'attacker'
        finally:os.close(original)
        with open(target,'wb') as handle:handle.write(data)
    if stage.endswith('swap-back'):
        os.rmdir(target) if directory else os.unlink(target)
        os.rename(held,target)
def same_relative(parent,name,expected,directory=False,content=False):
    fd=os.open(name,os.O_RDONLY|NOFOLLOW|DIRECTORY,dir_fd=parent) if directory else open_regular_at(parent,name)
    try:
        actual=identity(fd,content)
        if (actual[:3] if directory else actual)!=(expected[:3] if directory else expected):die('relative identity changed')
    finally:os.close(fd)
def wal_state(db_path,content=True):
    parent=open_chain(os.path.dirname(db_path),True);name=os.path.basename(db_path)+'-wal'
    try:
        try:fd=open_regular_at(parent,name)
        except FileNotFoundError:return None
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):die('invalid WAL')
            return identity(fd,content)
        finally:os.close(fd)
    finally:os.close(parent)
def backup(a,inherited_lease=None):
    workspace=os.path.realpath(a.workspace);ensure_narrow(a.backup_root,workspace,a.operations_root)
    if overlaps(a.backup_root,a.uploads) or overlaps(a.backup_root,a.db):die("source/root containment")
    root_parent=open_chain(os.path.dirname(a.backup_root),True);root_parent_state=directory_state(root_parent)
    root=open_chain(a.backup_root,True);db=open_chain(a.db);uploads=open_chain(a.uploads,True);lease=open_chain(a.writer_lease);key=open_chain(a.subscription_key_file);session=open_chain(a.session_secret_file);encryption=open_chain(a.encryption_key_file) if a.encryption_key_file else None;legacy=open_chain(a.legacy_secret_key_file) if a.legacy_secret_key_file else None
    if (encryption is None)==(legacy is None):die('exactly one effective CalDAV key is required')
    effective_caldav=encryption or legacy;caldav_key_source='ENCRYPTION_KEY' if encryption is not None else 'SECRET_KEY';vapid_private=open_chain(a.vapid_private_key_file);vapid_public=open_chain(a.vapid_public_key_file);vapid_subject=open_chain(a.vapid_subject_file)
    if inherited_lease is None:fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    elif identity(lease)[:3]!=identity(inherited_lease)[:3]:die('inherited backup lease mismatch')
    root_id,db_id,uploads_id,lease_id,key_id,session_id,effective_caldav_id,vapid_private_id,vapid_public_id,vapid_subject_id=identity(root),identity(db),identity(uploads),identity(lease,True),identity(key,True),identity(session,True),identity(effective_caldav,True),identity(vapid_private,True),identity(vapid_public,True),identity(vapid_subject,True);marker_id=marker(root,'.life-planner-backup-root','life-planner-backup-root-v3\n')
    effective_arg='encryption_key_file' if encryption is not None else 'legacy_secret_key_file';materials=[('writer_lease',lease,lease_id),('subscription_key_file',key,key_id),('session_secret_file',session,session_id),(effective_arg,effective_caldav,effective_caldav_id),('vapid_private_key_file',vapid_private,vapid_private_id),('vapid_public_key_file',vapid_public,vapid_public_id),('vapid_subject_file',vapid_subject,vapid_subject_id)]
    def revalidate_materials(content=False):
        for name,_fd,item_id in materials:reopen_same(getattr(a,name),item_id,content=content,metadata=not content)
    lease_value=read_all(lease,128).decode().strip();bootfd=open_chain('/proc/sys/kernel/random/boot_id');boot_id=read_all(bootfd,128).decode().strip();os.close(bootfd)
    if not UUID4.fullmatch(lease_value) or os.fstat(key).st_size!=32 or os.fstat(session).st_size<32 or os.fstat(effective_caldav).st_size<32 or os.fstat(vapid_private).st_size<32 or os.fstat(vapid_public).st_size<32 or not read_all(vapid_subject,4096).decode().strip().startswith(('mailto:','https:')):die("lease/secret material invalid")
    if (root_id[0],root_id[1]) in ((db_id[0],db_id[1]),(uploads_id[0],uploads_id[1])):die("source/root overlap")
    paths={'root':a.backup_root,'marker':os.path.join(a.backup_root,'.life-planner-backup-root'),'db':a.db,'uploads':a.uploads,'file':os.path.join(a.uploads,'x')}
    uploads_snapshot=tree_snapshot(uploads);uploads_state=directory_state(uploads);race('root',paths);race('root-swap-back',paths)
    if directory_state(root_parent)!=root_parent_state:die('backup root parent changed')
    reopen_same(a.backup_root,root_id,True);same_relative(root,'.life-planner-backup-root',marker_id,content=True)
    checkpoint_parent=open_chain(os.path.dirname(a.db),True);checkpoint_parent_id=identity(checkpoint_parent);checkpoint_parent_state=directory_state(checkpoint_parent);checkpoint_db=open_regular_at(checkpoint_parent,os.path.basename(a.db),os.O_RDWR);race('checkpoint-db-swap-back',paths)
    if directory_state(checkpoint_parent)!=checkpoint_parent_state:die('database parent changed before descriptor checkpoint')
    try:
        if identity(checkpoint_db)[:3]!=db_id[:3]:die('database changed before checkpoint')
        checkpoint=sqlite3.connect(f'file:/proc/self/fd/{checkpoint_db}?mode=rw',uri=True)
        try:checkpoint_row=checkpoint.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
        finally:checkpoint.close()
        if identity(checkpoint_db)[:3]!=db_id[:3]:die('database changed during checkpoint')
    finally:os.close(checkpoint_db)
    if not checkpoint_row or checkpoint_row[0]!=0 or checkpoint_row[1]!=checkpoint_row[2]:die('WAL checkpoint failed')
    if identity(checkpoint_parent)[:3]!=checkpoint_parent_id[:3]:die('database parent identity changed during checkpoint')
    db_id=identity(db);reopen_same(a.db,db_id,metadata=True);subscription_probe=run_probe(db,key);caldav_probe=run_caldav_probe(db,effective_caldav);before_db=identity(db,True);before_db_metadata=before_db[:6];before_wal=wal_state(a.db);before_wal_metadata=None if before_wal is None else before_wal[:6];db_parent=checkpoint_parent
    if before_wal is not None and before_wal[3]!=0:die('WAL not empty after checkpoint')
    parent_fds=[]
    for value in tuple(value for value in (a.db,a.uploads,a.writer_lease,a.subscription_key_file,a.session_secret_file,a.encryption_key_file,a.legacy_secret_key_file,a.vapid_private_key_file,a.vapid_public_key_file,a.vapid_subject_file) if value):
        parent=open_chain(os.path.dirname(value),True);parent_fds.append((parent,directory_state(parent)))
    root_parent_state=directory_state(root_parent)
    def parents_same():return directory_state(root_parent)==root_parent_state and all(directory_state(fd)==expected for fd,expected in parent_fds)
    os.mkdir(a.destination_name,0o700,dir_fd=root);os.fsync(root);METRICS['directory_fsyncs']+=1;target=os.open(a.destination_name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=root);target_id=identity(target);root_after_create=identity(root);published=False;complete_id=None
    try:
        paths['target']=os.path.join(a.backup_root,a.destination_name);paths['copy']=a.uploads
        for stage in ('target','target-swap-back','marker','marker-swap-back','marker-same-content','db','db-swap-back','uploads','nested-upload','file','file-swap-back'):race(stage,paths)
        if identity(root)!=root_after_create or identity(target)!=target_id or not parents_same() or directory_state(uploads)!=uploads_state:die('parent directory changed')
        reopen_same(a.db,db_id);reopen_same(a.uploads,uploads_id,True);revalidate_materials(True);same_relative(root,'.life-planner-backup-root',marker_id,content=True);same_relative(root,a.destination_name,target_id,True);list(walk(uploads))
        def guard():
            METRICS['guard_calls']+=1
            if identity(root)!=root_after_create or not parents_same() or directory_state(uploads)!=uploads_state:die('parent directory changed during copy')
            reopen_same(a.db,db_id,metadata=True);reopen_same(a.uploads,uploads_id,True,metadata=True);revalidate_materials(False);same_relative(root,'.life-planner-backup-root',marker_id,content=True);same_relative(root,a.destination_name,target_id,True)
            current_wal=wal_state(a.db,False);current_wal_metadata=None if current_wal is None else current_wal[:6]
            if identity(db)[:6]!=before_db_metadata or current_wal_metadata!=before_wal_metadata:die('source changed during copy')
        source_db=open_regular_at(db_parent,os.path.basename(a.db))
        if identity(source_db)[:3]!=db_id[:3]:die('database identity changed before copy')
        dest_db=os.open('database.sqlite3',os.O_RDWR|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=target)
        try:sqlite_backup_fd(source_db,target,'database.sqlite3',dest_db,guard)
        finally:os.close(source_db);os.close(dest_db)
        os.mkdir('uploads',0o700,dir_fd=target);dst=os.open('uploads',os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=target);copy_tree(uploads,dst,guard,{(row[0],row[1]):row[2:] for row in uploads_snapshot});os.close(dst)
        race('copy',paths);race('wal-race',paths)
        if identity(root)!=root_after_create or not parents_same() or directory_state(uploads)!=uploads_state:die('parent directory changed')
        reopen_same(a.db,db_id);reopen_same(a.uploads,uploads_id,True);revalidate_materials(True);same_relative(root,'.life-planner-backup-root',marker_id,content=True);same_relative(root,a.destination_name,target_id,True)
        if identity(db,True)!=before_db or wal_state(a.db)!=before_wal or tree_snapshot(uploads)!=uploads_snapshot:die("source changed during copy")
        copied_db=open_regular_at(target,'database.sqlite3')
        try:
            run_probe(copied_db,key);run_caldav_probe(copied_db,effective_caldav)
            check=sqlite3.connect(f'file:/proc/self/fd/{copied_db}?mode=ro',uri=True);integrity=check.execute('PRAGMA integrity_check').fetchall();check.close()
            if integrity!=[('ok',)]:die('copied SQLite integrity failed')
        finally:os.close(copied_db)
        expected_directories={'uploads',*(f"uploads/{row[1]}" for row in uploads_snapshot if row[0]=='directory')};expected_payload_paths={'database.sqlite3',*(f"uploads/{row[1]}" for row in uploads_snapshot if row[0]=='file')};actual_directories,actual_files=tree_paths(target)
        if set(actual_directories)!=expected_directories or set(actual_files)!=expected_payload_paths:die('backup payload topology changed')
        file_rows=hash_files(target);payload_paths=[p for p,_ in file_rows];tree_digest=hashlib.sha256(b''.join(p.encode()+b'\0'+h.encode()+b'\0' for p,h in file_rows)).hexdigest();sums_id=write_exclusive(target,'SHA256SUMS',b''.join(f"{h}  {p}\n".encode() for p,h in file_rows))
        metadata={'schema':'life-planner-backup-v3','app_commit':a.app_commit,'schema_version':a.schema_version,'sqlite_version':sqlite3.sqlite_version,'algorithms':{'files':'sha256','tree':'sha256-path-nul-digest-nul-v1','subscription':'aes-256-gcm-v1','caldav':'aes-256-gcm-v1'},'tree_digest':tree_digest,'payload_paths':payload_paths,'session_fingerprint':session_id[6],'caldav_key_source':caldav_key_source,'caldav_effective_key_fingerprint':effective_caldav_id[6],'vapid_private_key_fingerprint':vapid_private_id[6],'vapid_public_key_fingerprint':vapid_public_id[6],'vapid_subject_fingerprint':vapid_subject_id[6],'subscription_key_fingerprint':key_id[6],'source_identity':{'database':list(db_id[:2]),'uploads':list(uploads_id[:2])},'writer_stop':{'lease_id':lease_value,'boot_id':boot_id,'lease_dev':lease_id[0],'lease_ino':lease_id[1]},'wal_checkpoint':{'busy':checkpoint_row[0],'log_frames':checkpoint_row[1],'checkpointed_frames':checkpoint_row[2]},'subscription_decrypt_probe':subscription_probe,'caldav_decrypt_probe':caldav_probe}
        manifest_id=write_exclusive(target,'manifest.json',(json.dumps(metadata,sort_keys=True,separators=(',',':'))+'\n').encode());same_relative(root,a.destination_name,target_id,True)
        same_relative(target,'SHA256SUMS',sums_id,content=True);same_relative(target,'manifest.json',manifest_id,content=True)
        closed_rows=hash_files(target);payload_set=set(payload_paths);expected_before=payload_set|{'SHA256SUMS','manifest.json'};closed_directories,closed_files=tree_paths(target)
        if set(closed_directories)!=expected_directories or set(closed_files)!=expected_before or {path for path,_digest in closed_rows}!=expected_before or [(path,digest) for path,digest in closed_rows if path in payload_set]!=file_rows:die('closed backup tree changed before publish')
        reopen_same(a.db,db_id);reopen_same(a.uploads,uploads_id,True);revalidate_materials(True);same_relative(root,'.life-planner-backup-root',marker_id,content=True);same_relative(root,a.destination_name,target_id,True)
        if identity(db,True)!=before_db or wal_state(a.db)!=before_wal or tree_snapshot(uploads)!=uploads_snapshot:die('source changed before publish')
        os.fsync(target);METRICS['directory_fsyncs']+=1
        complete_id=write_exclusive(target,'COMPLETE',b'life-planner-backup-complete-v3\n');os.fsync(target);os.fsync(root);METRICS['directory_fsyncs']+=2
        same_relative(target,'SHA256SUMS',sums_id,content=True);same_relative(target,'manifest.json',manifest_id,content=True);same_relative(target,'COMPLETE',complete_id,content=True)
        closed_rows=hash_files(target);closed_directories,closed_files=tree_paths(target);expected_after={*expected_before,'COMPLETE'}
        if set(closed_directories)!=expected_directories or set(closed_files)!=expected_after or {path for path,_digest in closed_rows}!=expected_after or [(path,digest) for path,digest in closed_rows if path in payload_set]!=file_rows:die('closed backup tree changed after publish')
        metrics_path=os.environ.get('LIFE_PLANNER_TEST_METRICS')
        if os.environ.get('NODE_ENV')=='test' and metrics_path:
            with open(metrics_path,'w',encoding='utf8') as metrics_file:json.dump(METRICS,metrics_file,sort_keys=True)
        published=True
    finally:
        if not published and complete_id is not None:
            unlink_same(target,'COMPLETE',complete_id)
            os.fsync(root);METRICS['directory_fsyncs']+=1
        os.close(target)
        for fd,_ in parent_fds:os.close(fd)
        for fd in tuple(fd for fd in (root_parent,root,db_parent,db,uploads,lease,key,session,encryption,legacy,vapid_private,vapid_public,vapid_subject) if fd is not None):os.close(fd)
EXPECTED_MANIFEST={'schema','app_commit','schema_version','sqlite_version','algorithms','tree_digest','payload_paths','session_fingerprint','caldav_key_source','caldav_effective_key_fingerprint','vapid_private_key_fingerprint','vapid_public_key_fingerprint','vapid_subject_fingerprint','subscription_key_fingerprint','source_identity','writer_stop','wal_checkpoint','subscription_decrypt_probe','caldav_decrypt_probe'}
EXPECTED_TOP={'database.sqlite3','uploads','manifest.json','SHA256SUMS','COMPLETE'}
def hash_fd(fd):
    os.lseek(fd,0,0);h=hashlib.sha256()
    while True:
        chunk=os.read(fd,1024*1024)
        if not chunk:break
        h.update(chunk)
    os.lseek(fd,0,0);return h.hexdigest()
def load_closed_manifest(pair):
    fd=open_regular_at(pair,'manifest.json')
    try:value=json.loads(read_all(fd,1024*1024))
    finally:os.close(fd)
    if set(value)!=EXPECTED_MANIFEST or value.get('schema')!='life-planner-backup-v3':die('closed manifest keys/schema invalid')
    if value.get('algorithms')!={'files':'sha256','tree':'sha256-path-nul-digest-nul-v1','subscription':'aes-256-gcm-v1','caldav':'aes-256-gcm-v1'}:die('algorithm identity invalid')
    if value.get('subscription_decrypt_probe') not in ('decrypted-active-subscription','zero-active-subscriptions') or value.get('caldav_decrypt_probe') not in ('decrypted-caldav-credential','zero-caldav-credentials'):die('decrypt evidence invalid')
    if value.get('caldav_key_source') not in ('ENCRYPTION_KEY','SECRET_KEY'):die('CalDAV key source invalid')
    for field in ('tree_digest','session_fingerprint','caldav_effective_key_fingerprint','vapid_private_key_fingerprint','vapid_public_key_fingerprint','vapid_subject_fingerprint','subscription_key_fingerprint'):
        if not HEX64.fullmatch(value.get(field,'')):die(f'{field} invalid')
    if not COMMIT.fullmatch(value.get('app_commit','')) or not SCHEMA.fullmatch(value.get('schema_version','')):die('release identity invalid')
    if set(value.get('source_identity',{}))!={'database','uploads'} or any(not isinstance(x,list) or len(x)!=2 or not all(isinstance(i,int) for i in x) for x in value['source_identity'].values()):die('source identity invalid')
    if set(value.get('writer_stop',{}))!={'lease_id','boot_id','lease_dev','lease_ino'} or not UUID4.fullmatch(value['writer_stop'].get('lease_id','')):die('writer evidence invalid')
    if set(value.get('wal_checkpoint',{}))!={'busy','log_frames','checkpointed_frames'} or value['wal_checkpoint']['busy']!=0 or value['wal_checkpoint']['log_frames']!=value['wal_checkpoint']['checkpointed_frames']:die('WAL evidence invalid')
    return value
def payload_rows(pair):return [(path,digest) for path,digest in hash_files(pair) if path=='database.sqlite3' or path.startswith('uploads/')]
def read_sums(pair):
    fd=open_regular_at(pair,'SHA256SUMS')
    try:raw=read_all(fd,16*1024*1024).decode('ascii')
    finally:os.close(fd)
    rows={}
    for line in raw.splitlines():
        if len(line)<67 or line[64:66]!='  ':die('invalid sums')
        digest,name=line[:64],line[66:]
        if not HEX64.fullmatch(digest) or name in rows or name.startswith('/') or any(part in ('','.', '..') for part in name.split('/')):die('invalid sums')
        rows[name]=digest
    return rows
def inspect_pair_contents(pair,require_complete=True):
    if set(os.listdir(pair))!=(EXPECTED_TOP if require_complete else EXPECTED_TOP-{'COMPLETE'}):die('closed top-level path set mismatch')
    if require_complete:
        complete=open_regular_at(pair,'COMPLETE')
        try:
            if read_all(complete,128)!=b'life-planner-backup-complete-v3\n':die('incomplete pair')
        finally:os.close(complete)
    manifest=load_closed_manifest(pair);rows=payload_rows(pair);paths=[path for path,_ in rows]
    if paths!=sorted(paths) or manifest['payload_paths']!=paths or read_sums(pair)!=dict(rows):die('payload path closure mismatch')
    calculated=hashlib.sha256(b''.join(path.encode()+b'\0'+digest.encode()+b'\0' for path,digest in rows)).hexdigest()
    if calculated!=manifest['tree_digest']:die('tree digest mismatch')
    db=open_regular_at(pair,'database.sqlite3');uploads=os.open('uploads',os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=pair)
    connection=sqlite3.connect(f'file:/proc/self/fd/{db}?mode=ro&immutable=1',uri=True)
    try:
        if connection.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:die('SQLite integrity failed')
    finally:connection.close()
    return manifest,db,uploads
def material_fingerprints(a,allow_missing_push=False):
    opened=[];out={}
    try:
        if bool(a.encryption_key_file)==bool(a.legacy_secret_key_file):die('exactly one effective CalDAV key is required')
        effective_arg,effective_source=('encryption_key_file','ENCRYPTION_KEY') if a.encryption_key_file else ('legacy_secret_key_file','SECRET_KEY')
        fields=[('session_secret_file','session_fingerprint'),(effective_arg,'caldav_effective_key_fingerprint')];push_fields=[('vapid_private_key_file','vapid_private_key_fingerprint'),('vapid_public_key_file','vapid_public_key_fingerprint'),('vapid_subject_file','vapid_subject_fingerprint'),('subscription_key_file','subscription_key_fingerprint')]
        fields.extend((arg,key) for arg,key in push_fields if getattr(a,arg,None))
        for arg,key in fields:
            fd=open_chain(getattr(a,arg));opened.append((arg,fd,identity(fd,True)));out[key]=hash_fd(fd)
        by_name=dict((name,fd) for name,fd,_ in opened)
        if os.fstat(by_name[effective_arg]).st_size<32:die('CalDAV key length')
        if 'subscription_key_file' in by_name and os.fstat(by_name['subscription_key_file']).st_size!=32:die('subscription key length')
        if not allow_missing_push and any(arg not in by_name for arg,_ in push_fields):die('push material required')
        out['caldav_key_source']=effective_source;return out,opened
    except:
        for _,fd,_ in opened:os.close(fd)
        raise
def verify_pair(a,allow_push_mismatch=False):
    ensure_narrow(a.backup_root,os.path.realpath(a.workspace),a.operations_root);parent=open_chain(os.path.dirname(a.backup_root),True);parent_state=directory_state(parent);root=open_chain(a.backup_root,True);root_state=directory_state(root);root_id=identity(root);marker_id=marker(root,'.life-planner-backup-root','life-planner-backup-root-v3\n');pair=os.open(a.backup_name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=root);pair_state=directory_state(pair);pair_id=identity(pair);fds=[parent,root,pair]
    try:
        manifest,db,uploads=inspect_pair_contents(pair);fds.extend([db,uploads]);closed_files=[('database.sqlite3',db,identity(db,True))]
        for name in ('manifest.json','SHA256SUMS','COMPLETE'):
            fd=open_regular_at(pair,name);fds.append(fd);closed_files.append((name,fd,identity(fd,True)))
        uploads_snapshot=tree_snapshot(uploads);materials,material_fds=material_fingerprints(a,allow_missing_push=allow_push_mismatch);fds.extend(fd for _,fd,_ in material_fds)
        for key,expected in (('app_commit',a.expected_app_commit),('schema_version',a.expected_schema_version),('sqlite_version',a.expected_sqlite_version)):
            if manifest[key]!=expected:die(f'{key} mismatch')
        for field in ('session_fingerprint','caldav_key_source','caldav_effective_key_fingerprint'):
            if manifest[field]!=materials[field]:die(f'{field} mismatch')
        push_mismatch=any(manifest[field]!=materials.get(field) for field in ('vapid_private_key_fingerprint','vapid_public_key_fingerprint','vapid_subject_fingerprint','subscription_key_fingerprint'))
        if push_mismatch and not allow_push_mismatch:die('push fingerprint mismatch')
        material_map=dict((name,fd) for name,fd,_ in material_fds)
        if not push_mismatch and run_probe(db,material_map['subscription_key_file'])!=manifest['subscription_decrypt_probe']:die('subscription population/decrypt evidence changed')
        caldav_fd=material_map['encryption_key_file'] if manifest['caldav_key_source']=='ENCRYPTION_KEY' else material_map['legacy_secret_key_file']
        if run_caldav_probe(db,caldav_fd)!=manifest['caldav_decrypt_probe']:die('CalDAV population/decrypt evidence changed')
        if directory_state(parent)!=parent_state or directory_state(root)!=root_state or directory_state(pair)!=pair_state or tree_snapshot(uploads)!=uploads_snapshot:die('pair changed while verifying')
        reopen_same(a.backup_root,root_id,True);same_relative(root,'.life-planner-backup-root',marker_id,content=True);same_relative(root,a.backup_name,pair_id,True)
        for name,fd,item_id in material_fds:reopen_same(getattr(a,name),item_id,content=True)
        return {'fds':fds,'parent':parent,'root':root,'pair':pair,'db':db,'uploads':uploads,'manifest':manifest,'parent_state':parent_state,'root_state':root_state,'pair_state':pair_state,'root_id':root_id,'pair_id':pair_id,'marker_id':marker_id,'closed_files':closed_files,'uploads_snapshot':uploads_snapshot,'materials':material_fds,'push_mismatch':push_mismatch}
    except:
        for fd in reversed(fds):
            try:os.close(fd)
            except OSError:pass
        raise
def verified_guard(v,a,deep=False):
    if directory_state(v['root'])!=v['root_state'] or directory_state(v['pair'])!=v['pair_state'] or (deep and tree_snapshot(v['uploads'])!=v['uploads_snapshot']):die('verified source changed')
    reopen_same(a.backup_root,v['root_id'],True);same_relative(v['root'],'.life-planner-backup-root',v['marker_id'],content=True);same_relative(v['root'],a.backup_name,v['pair_id'],True)
    for name,fd,item_id in v['closed_files']:
        if identity(fd,True)!=item_id:die('retained pair file changed')
        same_relative(v['pair'],name,item_id,content=True)
    for name,fd,item_id in v['materials']:reopen_same(getattr(a,name),item_id,content=True)
def restore_race(stage,a):
    if os.environ.get('NODE_ENV')!='test' or os.environ.get('LIFE_PLANNER_TEST_RACE')!=stage:return
    if stage=='publish-revoke-marker-mutate':
        target=os.path.join(a.scratch_root,a.staging_name,'revoke-push-subscriptions-on-start');fd=os.open(target,os.O_WRONLY|os.O_TRUNC|NOFOLLOW)
        try:write_all(fd,b'attacker')
        finally:os.close(fd)
        return
    pair=os.path.join(a.backup_root,a.backup_name);base=stage.split('-',1)[1].replace('-same-content','').replace('-swap-back','').replace('-mutate','')
    paths={'root':a.backup_root,'pair':pair,'file':os.path.join(pair,'database.sqlite3'),'uploads':os.path.join(pair,'uploads'),'marker':os.path.join(a.scratch_root,'.life-planner-restore-root'),'staging':os.path.join(a.scratch_root,a.staging_name),'destination-file':os.path.join(a.scratch_root,a.staging_name,'database.sqlite3'),'destination-upload':os.path.join(a.scratch_root,a.staging_name,'uploads','x')}
    if base=='nested-upload':os.symlink('/tmp/attacker',os.path.join(paths['uploads'],'attacker-link'));return
    target=paths[base];held=target+'.validated-original';os.rename(target,held);directory=base in ('root','pair','uploads','staging')
    if directory:os.mkdir(target)
    else:
        source=os.open(held,os.O_RDONLY|NOFOLLOW)
        try:data=read_all(source) if 'same-content' in stage else b'attacker'
        finally:os.close(source)
        replacement=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600)
        try:write_all(replacement,data)
        finally:os.close(replacement)
    if stage.endswith('-mutate'):return
    if stage.endswith('swap-back'):
        os.rmdir(target) if directory else os.unlink(target);os.rename(held,target)
def restore(a):
    workspace=os.path.realpath(a.workspace);ensure_narrow(a.scratch_root,workspace,a.operations_root)
    if overlaps(a.backup_root,a.scratch_root):die('backup/scratch containment')
    v=verify_pair(a,allow_push_mismatch=True);scratch_parent=open_chain(os.path.dirname(a.scratch_root),True);scratch_parent_state=directory_state(scratch_parent);scratch=open_chain(a.scratch_root,True);scratch_id=identity(scratch);scratch_marker_id=marker(scratch,'.life-planner-restore-root','life-planner-restore-root-v3\n');os.mkdir(a.staging_name,0o700,dir_fd=scratch);os.fsync(scratch);target=os.open(a.staging_name,os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=scratch);target_id=identity(target);scratch_state=directory_state(scratch)
    def guard(deep=False):
        verified_guard(v,a,deep)
        if directory_state(scratch_parent)!=scratch_parent_state or directory_state(scratch)!=scratch_state:die('scratch path changed')
        reopen_same(a.scratch_root,scratch_id,True);same_relative(scratch,'.life-planner-restore-root',scratch_marker_id,content=True);same_relative(scratch,a.staging_name,target_id,True)
    try:
        for stage in ('pre-root','pre-root-swap-back','pre-pair','pre-pair-swap-back','pre-file','pre-file-swap-back','pre-uploads','pre-nested-upload','pre-marker','pre-marker-swap-back','pre-marker-same-content','pre-staging','pre-staging-swap-back'):restore_race(stage,a)
        if identity(target)!=target_id:die('restore staging identity changed before copy')
        guard();dst_db=os.open('database.sqlite3',os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=target);src_db=open_regular_at(v['pair'],'database.sqlite3')
        if identity(src_db,True)!=dict((name,item_id) for name,_,item_id in v['closed_files'])['database.sqlite3']:die('database changed before restore copy')
        try:copy_fd(src_db,dst_db,guard)
        finally:os.close(src_db);os.close(dst_db)
        os.mkdir('uploads',0o700,dir_fd=target);dst_uploads=os.open('uploads',os.O_RDONLY|DIRECTORY|NOFOLLOW,dir_fd=target);copy_tree(v['uploads'],dst_uploads,guard,{(row[0],row[1]):row[2:] for row in v['uploads_snapshot']});os.close(dst_uploads)
        for name in ('manifest.json','SHA256SUMS'):
            source=open_regular_at(v['pair'],name);destination=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=target)
            try:copy_fd(source,destination,guard)
            finally:os.close(source);os.close(destination)
        for stage in ('post-root','post-root-swap-back','post-pair','post-pair-swap-back','post-file','post-file-swap-back','post-uploads','post-nested-upload','post-marker','post-marker-swap-back','post-marker-same-content','post-staging','post-staging-swap-back'):restore_race(stage,a)
        guard();copied_manifest,restored_db,restored_uploads=inspect_pair_contents(target,require_complete=False)
        destination_fds=[restored_db,restored_uploads];destination_files=[('database.sqlite3',restored_db,identity(restored_db,True))]
        for name in ('manifest.json','SHA256SUMS'):
            retained=open_regular_at(target,name);destination_fds.append(retained);destination_files.append((name,retained,identity(retained,True)))
        destination_uploads_snapshot=tree_snapshot(restored_uploads);destination_uploads_state=directory_state(restored_uploads);destination_target_state=directory_state(target)
        def validate_destination():
            guard(True)
            if directory_state(target)!=destination_target_state or directory_state(restored_uploads)!=destination_uploads_state or tree_snapshot(restored_uploads)!=destination_uploads_snapshot:die('restore destination tree changed before publication')
            for name,retained,item_id in destination_files:
                if identity(retained,True)!=item_id:die('retained destination file changed')
                same_relative(target,name,item_id,content=True)
            if payload_rows(target)!=[(path,digest) for path,digest in read_sums(target).items()]:die('restored destination digest set changed')
            connection=sqlite3.connect(f'file:/proc/self/fd/{restored_db}?mode=ro&immutable=1',uri=True)
            try:
                if connection.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:die('restored SQLite integrity failed at publication')
            finally:connection.close()
            caldav_materials=dict((name,fd) for name,fd,_ in v['materials'])
            if not v['push_mismatch'] and run_probe(restored_db,caldav_materials['subscription_key_file'])!=copied_manifest['subscription_decrypt_probe']:die('restored decrypt evidence changed at publication')
            caldav_key=caldav_materials['encryption_key_file'] if copied_manifest['caldav_key_source']=='ENCRYPTION_KEY' else caldav_materials['legacy_secret_key_file']
            if run_caldav_probe(restored_db,caldav_key)!=copied_manifest['caldav_decrypt_probe']:die('restored CalDAV decrypt evidence changed at publication')
        try:
            if copied_manifest!=v['manifest']:die('copied manifest changed')
            validate_destination()
            for stage in ('publish-destination-file-mutate','publish-destination-file-swap-back','publish-destination-upload-mutate','publish-destination-upload-swap-back'):restore_race(stage,a)
            validate_destination()
            if v['push_mismatch']:
                revoke_id=write_exclusive(target,'revoke-push-subscriptions-on-start',b'required\n');revoke_fd=open_regular_at(target,'revoke-push-subscriptions-on-start');destination_fds.append(revoke_fd);destination_files.append(('revoke-push-subscriptions-on-start',revoke_fd,revoke_id));destination_target_state=directory_state(target);same_relative(target,'revoke-push-subscriptions-on-start',revoke_id,content=True);restore_race('publish-revoke-marker-mutate',a)
            validate_destination();complete_id=write_exclusive(target,'COMPLETE',b'life-planner-backup-complete-v3\n');destination_target_state=directory_state(target);same_relative(target,'COMPLETE',complete_id,content=True)
            validate_destination();restore_complete_id=write_exclusive(target,'RESTORE-COMPLETE',b'life-planner-restore-complete-v3\n');destination_target_state=directory_state(target);os.fsync(target);os.fsync(scratch)
            validate_destination();same_relative(target,'COMPLETE',complete_id,content=True);same_relative(target,'RESTORE-COMPLETE',restore_complete_id,content=True)
        finally:
            for descriptor in reversed(destination_fds):os.close(descriptor)
    finally:
        os.close(target);os.close(scratch);os.close(scratch_parent)
        for fd in reversed(v['fds']):os.close(fd)
NAME=re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$');HEX64=re.compile(r'^[0-9a-f]{64}$');COMMIT=re.compile(r'^[0-9a-f]{40}$');SCHEMA=re.compile(r'^[0-9]{14}$');SEMVER=re.compile(r'^[0-9]+\.[0-9]+\.[0-9]+$');UUID4=re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
def parser():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest='command',required=True);b=sub.add_parser('backup')
    for flag in ('operations-root','backup-root','db','uploads','writer-lease','subscription-key-file','session-secret-file','vapid-private-key-file','vapid-public-key-file','vapid-subject-file','app-commit','schema-version'):b.add_argument(f'--{flag}',required=True)
    b.add_argument('--encryption-key-file');b.add_argument('--legacy-secret-key-file')
    b.add_argument('--destination-name',required=True);b.add_argument('--workspace',default='/workspace')
    v=sub.add_parser('verify')
    for flag in ('operations-root','backup-root','backup-name','subscription-key-file','session-secret-file','vapid-private-key-file','vapid-public-key-file','vapid-subject-file','expected-app-commit','expected-schema-version','expected-sqlite-version'):v.add_argument(f'--{flag}',required=True)
    v.add_argument('--encryption-key-file');v.add_argument('--legacy-secret-key-file');v.add_argument('--workspace',default='/workspace')
    r=sub.add_parser('restore')
    for flag in ('operations-root','backup-root','backup-name','scratch-root','staging-name','session-secret-file','expected-app-commit','expected-schema-version','expected-sqlite-version'):r.add_argument(f'--{flag}',required=True)
    for flag in ('subscription-key-file','vapid-private-key-file','vapid-public-key-file','vapid-subject-file','encryption-key-file','legacy-secret-key-file'):r.add_argument(f'--{flag}')
    r.add_argument('--workspace',default='/workspace')
    i=sub.add_parser('inspect-release');i.add_argument('--pair',required=True)
    return p
def validate_cli(a):
    for field in ('destination_name','backup_name','staging_name'):
        if hasattr(a,field) and not NAME.fullmatch(getattr(a,field)):die(f'invalid {field}')
    commit=getattr(a,'app_commit',getattr(a,'expected_app_commit',''));schema=getattr(a,'schema_version',getattr(a,'expected_schema_version',''))
    if not COMMIT.fullmatch(commit) or not SCHEMA.fullmatch(schema):die('invalid release identity')
    if bool(getattr(a,'encryption_key_file',None))==bool(getattr(a,'legacy_secret_key_file',None)):die('exactly one effective CalDAV key is required')
    if hasattr(a,'expected_sqlite_version') and not SEMVER.fullmatch(a.expected_sqlite_version):die('invalid SQLite version')
def main():
    a=parser().parse_args()
    if a.command=='inspect-release':
        pair=open_chain(a.pair,True);pair_id=identity(pair)
        try:
            manifest,db,uploads=inspect_pair_contents(pair);manifest_fd=open_regular_at(pair,'manifest.json')
            try:result={'pair_manifest_sha256':hash_fd(manifest_fd),'tree_digest':manifest['tree_digest'],'app_commit':manifest['app_commit'],'schema_version':manifest['schema_version']}
            finally:os.close(manifest_fd);os.close(db);os.close(uploads)
            reopen_same(a.pair,pair_id,True);print(json.dumps(result,sort_keys=True,separators=(',',':')));return
        finally:os.close(pair)
    validate_cli(a)
    if a.command=='backup':backup(a);return
    if a.command=='verify':
        verified=verify_pair(a)
        for fd in reversed(verified['fds']):os.close(fd)
        print('verified');return
    restore(a)
if __name__=='__main__':
    try:main()
    except Exception as error:print(f'ERROR: {error}',file=sys.stderr);sys.exit(64)
