#!/usr/bin/env python3
import argparse,ctypes,errno,fcntl,hashlib,importlib.util,json,os,re,sqlite3,stat,subprocess,sys
sys.dont_write_bytecode=True
HERE=os.path.dirname(os.path.realpath(__file__));SPEC=importlib.util.spec_from_file_location('safe_pair',os.path.join(HERE,'safe-pair.py'));safe=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(safe)
NAME=re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$');HEX64=re.compile(r'^[0-9a-f]{64}$');COMMIT=re.compile(r'^[0-9a-f]{40}$');SCHEMA=re.compile(r'^[0-9]{14}$');PHASES={'declared','safety-complete','prepared','stage-accepted','promoted','rolled-back','stage-failed','archiving-commit','archiving-rollback','archiving-stage-failed','committed','rollback-closed','stage-failed-closed'};LIBC=ctypes.CDLL(None,use_errno=True);AT_FDCWD=-100;RENAME_EXCHANGE=2
def fail(message):raise RuntimeError(message)
def fsync_dir(path):fd=safe.open_chain(path,True);os.fsync(fd);os.close(fd)
def read_bytes(path,limit=1024*1024):
    fd=safe.open_chain(path)
    try:return safe.read_all(fd,limit)
    finally:os.close(fd)
def digest(path):return hashlib.sha256(read_bytes(path,16*1024*1024)).hexdigest()
def digest_file(path):
    fd=safe.open_chain(path);before=safe.identity(fd);hasher=hashlib.sha256()
    try:
        while True:
            chunk=os.read(fd,1024*1024)
            if not chunk:break
            hasher.update(chunk)
        if safe.identity(fd)!=before:fail('runtime artifact changed while hashing')
        return hasher.hexdigest()
    finally:os.close(fd)
def exact_json(path,keys):
    value=json.loads(read_bytes(path).decode())
    if set(value)!=set(keys):fail('closed JSON keys invalid')
    return value
def write_new(path,value,mode=0o600):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    try:safe.write_all(fd,(json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode());os.fsync(fd)
    finally:os.close(fd)
    fsync_dir(os.path.dirname(path))
def replace_json(path,value):
    parent=os.path.dirname(path);temporary=os.path.join(parent,f'.restore-journal.{os.getpid()}.tmp')
    if os.path.lexists(temporary):fail('stale journal temporary')
    write_new(temporary,value);os.replace(temporary,path);fsync_dir(parent)
def layout(root,restore_id):
    retention=os.path.join(root,'recovery-retention')
    return{'root':root,'lease':os.path.join(root,'life-planner-writer.lease'),'live':os.path.join(root,'live-instance'),'stage':os.path.join(root,f'restore-staged-{restore_id}'),'journal':os.path.join(root,'restore-journal.json'),'retention':retention,'safety':os.path.join(retention,'displaced-safety'),'post_receipt':os.path.join(root,f'restore-post-promote-{restore_id}.json'),'rollback_receipt':os.path.join(root,f'restore-post-rollback-{restore_id}.json'),'archived_generation':os.path.join(retention,'displaced-generation'),'archived_journal':os.path.join(retention,'last-restore.json'),'archived_post_receipt':os.path.join(retention,'last-post-promote.json'),'archived_rollback_receipt':os.path.join(retention,'last-post-rollback.json'),'archived_stage_failure':os.path.join(retention,'last-stage-failure.json')}
def validate_root(root):
    if not os.path.isabs(root):fail('operations root must be absolute')
    root=os.path.realpath(root);workspace=os.path.realpath('/workspace')
    if root in ('/',workspace) or os.path.commonpath((root,workspace)) in (root,workspace):fail('operations root/workspace overlap')
    root_fd=safe.open_chain(root,True);bound=f'/proc/self/fd/{root_fd}'
    try:
        if read_bytes(os.path.join(bound,'.life-planner-operations-root'),128)!=b'life-planner-operations-root-v1\n':fail('operations marker invalid')
    except Exception:
        os.close(root_fd);raise
    return root,root_fd,bound
GENERATION_KEYS=['app_commit','generation_id','hermes_archive_sha256','hermes_tree_digest','image_archive_sha256','image_id','release_manifest_sha256','runtime_config_digest','schema','schema_version','session_fingerprint','tree_digest']
def generation(directory):
    value=exact_json(os.path.join(directory,'.life-planner-instance.json'),GENERATION_KEYS)
    if value['schema']!='life-planner-instance-generation-v1' or not NAME.fullmatch(value['generation_id']) or not COMMIT.fullmatch(value['app_commit']) or not SCHEMA.fullmatch(value['schema_version']) or not re.fullmatch(r'sha256:[0-9a-f]{64}',value['image_id']):fail('generation marker invalid')
    for key in ('session_fingerprint','tree_digest','hermes_archive_sha256','hermes_tree_digest','image_archive_sha256','release_manifest_sha256','runtime_config_digest'):
        if not HEX64.fullmatch(value[key]):fail('generation digest invalid')
    return value
def runtime_selection(a,expected_tree_digest):
    raw=read_bytes(a.target_release_manifest,2*1024*1024);release=json.loads(raw)
    if release.get('schema')!='life-planner-local-release-v2' or release.get('app',{}).get('commit')!=a.target_app_commit or release.get('app',{}).get('local_image_id')!=a.target_image_id or release.get('app',{}).get('schema_version')!=a.target_schema_version:fail('target release selection invalid')
    image_hash=digest_file(a.target_image_archive);hermes_hash=digest_file(a.target_hermes_archive)
    if release['app'].get('docker_archive_sha256')!=image_hash or release.get('hermes',{}).get('bundle_archive_sha256')!=hermes_hash or not HEX64.fullmatch(release['hermes'].get('bundle_tree_sha256','')) or release.get('backup',{}).get('tree_digest')!=expected_tree_digest:fail('target runtime artifacts mismatch')
    return{'schema':'life-planner-runtime-selection-v1','app_commit':a.target_app_commit,'image_id':a.target_image_id,'release_manifest_sha256':hashlib.sha256(raw).hexdigest(),'image_archive_sha256':image_hash,'hermes_archive_sha256':hermes_hash,'hermes_tree_digest':release['hermes']['bundle_tree_sha256']}
def runtime_digest(paths):
    hasher=hashlib.sha256()
    for role,file in sorted(paths.items()):hasher.update(role.encode()+b'\0'+digest_file(file).encode()+b'\0')
    return hasher.hexdigest()
def copy_regular(source,destination,mode=0o600):
    src=safe.open_chain(source);before=safe.identity(src);dst=os.open(destination,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    try:
        while True:
            chunk=os.read(src,1024*1024)
            if not chunk:break
            safe.write_all(dst,chunk)
        os.fsync(dst)
        if safe.identity(src)!=before:fail('runtime artifact changed while copying')
    finally:os.close(dst);os.close(src)
    fsync_dir(os.path.dirname(destination))
def install_target_runtime(a,p,selection):
    runtime=os.path.join(p['stage'],'runtime');os.mkdir(runtime,0o700)
    caldav_source=a.target_encryption_key_file or a.target_legacy_secret_key_file;caldav_name='encryption.key' if a.target_encryption_key_file else 'secret.key'
    paths={'session.secret':a.new_session_secret_file,caldav_name:caldav_source,'subscription.key':a.new_subscription_key_file,'vapid.private':a.new_vapid_private_key_file,'vapid.public':a.new_vapid_public_key_file,'vapid.subject':a.new_vapid_subject_file,'release-manifest.json':a.target_release_manifest,'life-planner.tar':a.target_image_archive,'hermes-life-planner.tar':a.target_hermes_archive}
    for name,source in paths.items():copy_regular(source,os.path.join(runtime,name),0o600)
    write_new(os.path.join(runtime,'selection.json'),selection,0o600);fsync_dir(runtime)
    copied={name:os.path.join(runtime,name) for name in paths}
    rows=[f'{name}:{digest_file(file)}' for name,file in sorted(copied.items()) if name in {'session.secret','subscription.key','vapid.private','vapid.public','vapid.subject','encryption.key','secret.key'}]
    return hashlib.sha256(('\n'.join(rows)+'\n').encode()).hexdigest()
def clean_sqlite(directory):
    db=os.path.join(directory,'database.sqlite3');parent=safe.open_chain(directory,True);dbfd=safe.open_regular_at(parent,'database.sqlite3',os.O_RDWR)
    try:
        connection=sqlite3.connect(f'file:/proc/self/fd/{dbfd}?mode=rw',uri=True)
        try:row=connection.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
        finally:connection.close()
        if not row or row[0]!=0 or row[1]!=row[2]:fail('generation WAL checkpoint failed')
    finally:os.close(dbfd);os.close(parent)
    for suffix in ('-wal','-shm'):
        item=db+suffix
        if os.path.lexists(item):
            st=os.lstat(item)
            if not stat.S_ISREG(st.st_mode) or st.st_size!=0:fail('generation sidecar not clean')
def exchange(left,right):
    if os.stat(os.path.dirname(left)).st_dev!=os.stat(os.path.dirname(right)).st_dev:fail('generation exchange crosses filesystems')
    ctypes.set_errno(0)
    result=LIBC.renameat2(AT_FDCWD,os.fsencode(left),AT_FDCWD,os.fsencode(right),RENAME_EXCHANGE)
    if result!=0:
        code=ctypes.get_errno()
        unsupported=(errno.ENOSYS,errno.EINVAL,errno.EXDEV,errno.ENOTEMPTY,getattr(errno,'EOPNOTSUPP',errno.ENOTSUP))
        if code in unsupported and os.environ.get('NODE_ENV')=='test' and os.environ.get('LIFE_PLANNER_ALLOW_TEST_NONATOMIC_EXCHANGE')=='1':
            # Docker Desktop's disposable bind-mounted QA fixtures reject
            # RENAME_EXCHANGE with ENOTEMPTY.  Production never enters this
            # deliberately non-crash-safe path: it requires both test gates.
            parent=os.path.dirname(left);temporary=os.path.join(parent,f'.life-planner-test-exchange-{os.getpid()}-{os.urandom(8).hex()}')
            try:
                os.rename(left,temporary)
                try:
                    os.rename(right,left)
                    try:os.rename(temporary,right)
                    except Exception:
                        os.rename(left,right);os.rename(temporary,left);raise
                except Exception:
                    if os.path.lexists(temporary) and not os.path.lexists(left):os.rename(temporary,left)
                    raise
                fsync_dir(parent);return
            finally:
                if os.path.lexists(temporary):fail('test generation exchange cleanup failed')
        if code in unsupported:fail('atomic generation exchange unsupported')
        raise OSError(code,os.strerror(code))
    fsync_dir(os.path.dirname(left))
def copy_verified(v,destination,a):
    os.mkdir(destination,0o700);target=safe.open_chain(destination,True)
    try:
        safe.verified_guard(v,a,True);db=os.open('database.sqlite3',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=target)
        try:safe.copy_fd(v['db'],db,lambda:safe.verified_guard(v,a,False))
        finally:os.close(db)
        os.mkdir('uploads',0o700,dir_fd=target);uploads=os.open('uploads',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=target)
        try:safe.copy_tree(v['uploads'],uploads,lambda:safe.verified_guard(v,a,False),{(row[0],row[1]):row[2:] for row in v['uploads_snapshot']})
        finally:os.close(uploads)
        os.fsync(target);safe.verified_guard(v,a,True)
    finally:os.close(target)
    fsync_dir(os.path.dirname(destination))
def material_args(a,p):
    return argparse.Namespace(operations_root=p['root'],backup_root=a.target_backup_root,backup_name=a.target_backup_name,session_secret_file=a.target_session_secret_file,encryption_key_file=a.target_encryption_key_file,legacy_secret_key_file=a.target_legacy_secret_key_file,subscription_key_file=a.target_subscription_key_file,vapid_private_key_file=a.target_vapid_private_key_file,vapid_public_key_file=a.target_vapid_public_key_file,vapid_subject_file=a.target_vapid_subject_file,expected_app_commit=a.target_app_commit,expected_schema_version=a.target_schema_version,expected_sqlite_version=a.target_sqlite_version,workspace=a.workspace)
def runtime_secret_paths(directory):
    runtime=os.path.join(directory,'runtime');encryption=os.path.join(runtime,'encryption.key');legacy=os.path.join(runtime,'secret.key')
    if os.path.lexists(encryption)==os.path.lexists(legacy):fail('generation CalDAV selector invalid')
    return{'session':os.path.join(runtime,'session.secret'),'encryption':encryption if os.path.lexists(encryption) else None,'legacy':legacy if os.path.lexists(legacy) else None,'subscription':os.path.join(runtime,'subscription.key'),'vapid_private':os.path.join(runtime,'vapid.private'),'vapid_public':os.path.join(runtime,'vapid.public'),'vapid_subject':os.path.join(runtime,'vapid.subject')}
def safety_args(a,p):
    old=generation(p['live']);secrets=runtime_secret_paths(p['live'])
    return argparse.Namespace(operations_root=p['root'],backup_root=p['retention'],destination_name='displaced-safety',db=os.path.join(p['live'],'database.sqlite3'),uploads=os.path.join(p['live'],'uploads'),writer_lease=p['lease'],subscription_key_file=secrets['subscription'],session_secret_file=secrets['session'],encryption_key_file=secrets['encryption'],legacy_secret_key_file=secrets['legacy'],vapid_private_key_file=secrets['vapid_private'],vapid_public_key_file=secrets['vapid_public'],vapid_subject_file=secrets['vapid_subject'],app_commit=old['app_commit'],schema_version=old['schema_version'],workspace=a.workspace)
def journal_value(a,p,old,target,phase,push_mismatch):
    return{'schema':'life-planner-restore-journal-v1','restore_id':a.restore_id,'phase':phase,'live_child':'live-instance','staged_child':os.path.basename(p['stage']),'old_generation_id':old['generation_id'],'target_generation_id':target['generation_id'],'old_app_commit':old['app_commit'],'target_app_commit':target['app_commit'],'old_image_id':old['image_id'],'target_image_id':target['image_id'],'old_schema_version':old['schema_version'],'target_schema_version':target['schema_version'],'old_sqlite_version':sqlite3.sqlite_version,'target_sqlite_version':a.target_sqlite_version,'old_session_fingerprint':old['session_fingerprint'],'target_session_fingerprint':target['session_fingerprint'],'safety_child':os.path.relpath(p['safety'],p['root']),'target_tree_digest':target['tree_digest'],'push_reenrollment_required':bool(push_mismatch)}
JOURNAL_KEYS=['live_child','old_app_commit','old_generation_id','old_image_id','old_schema_version','old_session_fingerprint','old_sqlite_version','phase','push_reenrollment_required','restore_id','safety_child','schema','staged_child','target_app_commit','target_generation_id','target_image_id','target_schema_version','target_session_fingerprint','target_sqlite_version','target_tree_digest']
def load_journal(p,restore_id):
    value=exact_json(p['journal'],JOURNAL_KEYS)
    if value['schema']!='life-planner-restore-journal-v1' or value['restore_id']!=restore_id or value['phase'] not in PHASES or value['live_child']!='live-instance' or value['staged_child']!=os.path.basename(p['stage']) or value['safety_child']!=os.path.relpath(p['safety'],p['root']):fail('restore journal authority invalid')
    for key in ('old_app_commit','target_app_commit'):
        if not COMMIT.fullmatch(value[key]):fail('restore journal commit invalid')
    for key in ('old_generation_id','target_generation_id'):
        if not NAME.fullmatch(value[key]):fail('restore journal generation invalid')
    for key in ('old_session_fingerprint','target_session_fingerprint','target_tree_digest'):
        if not HEX64.fullmatch(value[key]):fail('restore journal digest invalid')
    for key in ('old_schema_version','target_schema_version'):
        if not SCHEMA.fullmatch(value[key]):fail('restore journal schema version invalid')
    for key in ('old_image_id','target_image_id'):
        if not re.fullmatch(r'sha256:[0-9a-f]{64}',value[key]):fail('restore journal image invalid')
    return value
def generation_pair(p):
    if not os.path.isdir(p['live']) or not os.path.isdir(p['stage']):fail('restore generation missing')
    return generation(p['live']),generation(p['stage'])
def move_generation_to_retention(p,expected_id,allow_partial=False):
    if os.path.lexists(p['stage']):
        if os.path.lexists(p['archived_generation']):fail('retained generation collision')
        staged=os.lstat(p['stage'])
        if not stat.S_ISDIR(staged.st_mode) or stat.S_ISLNK(staged.st_mode):fail('retained generation type invalid')
        marker=os.path.join(p['stage'],'.life-planner-instance.json')
        if not allow_partial and generation(p['stage'])['generation_id']!=expected_id:fail('retained generation identity invalid')
        if allow_partial and os.path.lexists(marker) and generation(p['stage'])['generation_id']!=expected_id:fail('partial generation identity invalid')
        os.rename(p['stage'],p['archived_generation']);fsync_dir(p['root']);fsync_dir(p['retention'])
    elif allow_partial:return
    elif not os.path.isdir(p['archived_generation']):fail('retained generation missing')
    elif not allow_partial and generation(p['archived_generation'])['generation_id']!=expected_id:fail('retained generation missing')
def move_receipt(source,destination,expected):
    if os.path.lexists(source):
        if os.path.lexists(destination):fail('retained receipt collision')
        if exact_json(source,expected.keys())!=expected:fail('restore receipt invalid')
        os.rename(source,destination);fsync_dir(os.path.dirname(source));fsync_dir(os.path.dirname(destination))
    elif exact_json(destination,expected.keys())!=expected:fail('retained receipt missing')
def recovery_kill(point):
    if os.environ.get('NODE_ENV')=='test' and os.environ.get('LIFE_PLANNER_RECOVERY_KILL_POINT')==point:os._exit(93)
def archive_terminal(p,state,kind):
    table={
      'commit':('archiving-commit','committed',state['old_generation_id'],p['post_receipt'],p['archived_post_receipt'],{'schema':'life-planner-post-promote-v1','restore_id':state['restore_id'],'app_commit':state['target_app_commit'],'image_id':state['target_image_id'],'old_session':'denied-http','old_api_token':'denied-http-mcp','hermes_token':'issued-by-owner-and-three-tools-passed','planner_smoke':'get-preview-apply-passed','push':'reenrollment-required' if state['push_reenrollment_required'] else 'tested'}),
      'rollback':('archiving-rollback','rollback-closed',state['target_generation_id'],p['rollback_receipt'],p['archived_rollback_receipt'],{'schema':'life-planner-post-rollback-v1','restore_id':state['restore_id'],'app_commit':state['old_app_commit'],'image_id':state['old_image_id'],'session':'original-accepted','planner_smoke':'get-preview-apply-passed','readiness':'passed'}),
    }
    if kind=='stage-failed':
        archiving,terminal,expected_id='archiving-stage-failed','stage-failed-closed',state['target_generation_id']
        if not os.path.lexists(p['archived_stage_failure']):write_new(p['archived_stage_failure'],{'schema':'life-planner-stage-failure-v1','restore_id':state['restore_id'],'target_app_commit':state['target_app_commit'],'result':'retained-before-promotion'},0o600)
        receipt_source=receipt_destination=receipt_expected=None
    else:archiving,terminal,expected_id,receipt_source,receipt_destination,receipt_expected=table[kind]
    if state['phase'] not in {archiving,terminal,'stage-failed' if kind=='stage-failed' else 'promoted' if kind=='commit' else 'rolled-back'}:fail('restore terminal phase invalid')
    if state['phase'] not in {archiving,terminal}:
        state['phase']=archiving;replace_json(p['journal'],state);recovery_kill(f'after-{archiving}')
    move_generation_to_retention(p,expected_id,kind=='stage-failed')
    if receipt_expected is not None:move_receipt(receipt_source,receipt_destination,receipt_expected)
    if state['phase']!=terminal:state['phase']=terminal;replace_json(p['journal'],state)
    if os.path.lexists(p['archived_journal']):fail('retained journal collision')
    os.rename(p['journal'],p['archived_journal']);fsync_dir(p['root']);fsync_dir(p['retention'])
def archived_terminal(p,restore_id,phase):
    if os.path.lexists(p['journal']):return False
    if not os.path.lexists(p['archived_journal']):return False
    return load_archived_journal(p,restore_id)['phase']==phase
def load_archived_journal(p,restore_id):
    value=exact_json(p['archived_journal'],JOURNAL_KEYS)
    if value['restore_id']!=restore_id or value['schema']!='life-planner-restore-journal-v1':fail('archived journal authority invalid')
    return value
def prepare(a):
    root,root_fd,bound_root=validate_root(a.operations_root);p=layout(bound_root,a.restore_id)
    if os.path.lexists(p['journal']) or os.path.lexists(p['stage']):fail('restore attempt already exists')
    if any(os.path.lexists(p[name]) for name in ('safety','archived_generation','archived_journal','archived_post_receipt','archived_rollback_receipt','archived_stage_failure')):fail('displaced safety generation requires explicit operator export and acknowledgement')
    lease=safe.open_chain(p['lease']);fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    try:
        old=generation(p['live']);retention_stat=os.lstat(p['retention'])
        if not stat.S_ISDIR(retention_stat.st_mode) or stat.S_ISLNK(retention_stat.st_mode) or read_bytes(os.path.join(p['retention'],'.life-planner-backup-root'),128)!=b'life-planner-backup-root-v3\n':fail('recovery retention invalid')
        target_args=material_args(a,p);verified=safe.verify_pair(target_args,allow_push_mismatch=True)
        try:
            selection=runtime_selection(a,verified['manifest']['tree_digest']);new_session_fingerprint=hashlib.sha256(read_bytes(a.new_session_secret_file)).hexdigest()
            if new_session_fingerprint in {old['session_fingerprint'],verified['manifest']['session_fingerprint']}:fail('fresh restored session secret required')
            push_roles={'subscription_key_fingerprint':a.new_subscription_key_file,'vapid_private_key_fingerprint':a.new_vapid_private_key_file,'vapid_public_key_fingerprint':a.new_vapid_public_key_file,'vapid_subject_fingerprint':a.new_vapid_subject_file}
            runtime_push_mismatch=any(digest_file(file)!=verified['manifest'][field] for field,file in push_roles.items())
            target={'schema':'life-planner-instance-generation-v1','generation_id':f'target-{a.restore_id}','app_commit':a.target_app_commit,'image_id':a.target_image_id,'schema_version':a.target_schema_version,'session_fingerprint':new_session_fingerprint,'tree_digest':verified['manifest']['tree_digest'],'release_manifest_sha256':selection['release_manifest_sha256'],'image_archive_sha256':selection['image_archive_sha256'],'hermes_archive_sha256':selection['hermes_archive_sha256'],'hermes_tree_digest':selection['hermes_tree_digest'],'runtime_config_digest':'0'*64};state=journal_value(a,p,old,target,'declared',bool(verified['push_mismatch'] or runtime_push_mismatch));write_new(p['journal'],state)
            clean_sqlite(p['live']);safe.backup(safety_args(a,p),inherited_lease=lease);state['phase']='safety-complete';replace_json(p['journal'],state)
            copy_verified(verified,p['stage'],target_args);target['runtime_config_digest']=install_target_runtime(a,p,selection);write_new(os.path.join(p['stage'],'.life-planner-instance.json'),target,0o600)
            finalization={'schema':'life-planner-restore-finalization-v1','restore_id':a.restore_id,'new_session_fingerprint':target['session_fingerprint'],'revoke_all_api_tokens':True,'revoke_push':state['push_reenrollment_required']};write_new(os.path.join(p['stage'],'finalize-restored-instance.json'),finalization)
            state['phase']='prepared';replace_json(p['journal'],state);print(json.dumps(state,sort_keys=True))
        finally:
            for descriptor in reversed(verified['fds']):os.close(descriptor)
    finally:os.close(lease);os.close(root_fd)
def activate(a):
    root,root_fd,bound_root=validate_root(a.operations_root);p=layout(bound_root,a.restore_id);state=load_journal(p,a.restore_id);lease=safe.open_chain(p['lease']);fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    try:
        if state['phase']!='prepared':fail('restore activation phase invalid')
        live,staged=generation_pair(p)
        if live['generation_id']!=state['old_generation_id'] or staged['generation_id']!=state['target_generation_id']:fail('restore activation identities invalid')
        receipt=exact_json(os.path.join(p['stage'],'stage-acceptance.json'),['app_commit','finalization','hermes_read','image_id','migrations','planner_get_preview_apply','readiness','restore_id','schema'])
        expected={'schema':'life-planner-stage-acceptance-v1','restore_id':a.restore_id,'app_commit':state['target_app_commit'],'image_id':state['target_image_id'],'migrations':'passed','readiness':'passed','planner_get_preview_apply':'passed','hermes_read':'passed','finalization':'passed'}
        if receipt!=expected:fail('staged acceptance receipt invalid')
        if os.path.lexists(os.path.join(p['stage'],'finalize-restored-instance.json')):fail('staged finalization not consumed')
        clean_sqlite(p['stage']);state['phase']='stage-accepted';replace_json(p['journal'],state)
        if os.environ.get('NODE_ENV')=='test' and os.environ.get('LIFE_PLANNER_RECOVERY_KILL_POINT')=='before-exchange':os._exit(91)
        exchange(p['live'],p['stage'])
        if os.environ.get('NODE_ENV')=='test' and os.environ.get('LIFE_PLANNER_RECOVERY_KILL_POINT')=='after-exchange':os._exit(92)
        live,staged=generation_pair(p)
        if live['generation_id']!=state['target_generation_id'] or staged['generation_id']!=state['old_generation_id']:fail('generation exchange identity mismatch')
        state['phase']='promoted';replace_json(p['journal'],state);print(json.dumps(state,sort_keys=True))
    finally:os.close(lease);os.close(root_fd)
def recover(a):
    root,root_fd,bound_root=validate_root(a.operations_root);p=layout(bound_root,a.restore_id)
    if a.decision=='abort-stage' and archived_terminal(p,a.restore_id,'stage-failed-closed'):os.close(root_fd);return
    state=load_journal(p,a.restore_id);lease=safe.open_chain(p['lease']);fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    try:
        if a.decision=='abort-stage':
            if state['phase'] not in {'declared','safety-complete','prepared','stage-failed','archiving-stage-failed','stage-failed-closed'}:fail('stage abort phase invalid')
            if generation(p['live'])['generation_id']!=state['old_generation_id']:fail('stage abort live identity invalid')
            state['phase']='stage-failed';replace_json(p['journal'],state);archive_terminal(p,state,'stage-failed');return
        if state['phase'] not in {'stage-accepted','promoted','rolled-back'}:fail('restore recovery phase invalid')
        live,staged=generation_pair(p);pair=(live['generation_id'],staged['generation_id']);old_target=(state['old_generation_id'],state['target_generation_id']);target_old=(state['target_generation_id'],state['old_generation_id'])
        if pair not in {old_target,target_old}:fail('restore recovery generation identities invalid')
        want_target=a.decision=='promote'
        if (want_target and pair==old_target) or (not want_target and pair==target_old):exchange(p['live'],p['stage'])
        live,staged=generation_pair(p);expected=target_old if want_target else old_target
        if (live['generation_id'],staged['generation_id'])!=expected:fail('restore recovery exchange failed')
        clean_sqlite(p['live']);state['phase']='promoted' if want_target else 'rolled-back';replace_json(p['journal'],state);print(json.dumps(state,sort_keys=True))
    finally:os.close(lease);os.close(root_fd)
def commit(a):
    root,root_fd,bound_root=validate_root(a.operations_root);p=layout(bound_root,a.restore_id)
    if archived_terminal(p,a.restore_id,'committed'):os.close(root_fd);return
    state=load_journal(p,a.restore_id);lease=safe.open_chain(p['lease']);fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    try:
        if state['phase'] not in {'promoted','archiving-commit','committed'}:fail('commit phase invalid')
        if os.path.isdir(p['stage']):
            live,staged=generation_pair(p)
            if live['generation_id']!=state['target_generation_id'] or staged['generation_id']!=state['old_generation_id']:fail('commit generation invalid')
        elif generation(p['live'])['generation_id']!=state['target_generation_id']:fail('commit live generation invalid')
        archive_terminal(p,state,'commit')
    finally:os.close(lease);os.close(root_fd)
def close_rollback(a):
    root,root_fd,bound_root=validate_root(a.operations_root);p=layout(bound_root,a.restore_id)
    if archived_terminal(p,a.restore_id,'rollback-closed'):os.close(root_fd);return
    state=load_journal(p,a.restore_id);lease=safe.open_chain(p['lease']);fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
    try:
        if state['phase'] not in {'rolled-back','archiving-rollback','rollback-closed'}:fail('rollback close phase invalid')
        if os.path.isdir(p['stage']):
            live,staged=generation_pair(p)
            if live['generation_id']!=state['old_generation_id'] or staged['generation_id']!=state['target_generation_id']:fail('rollback close generation invalid')
        elif generation(p['live'])['generation_id']!=state['old_generation_id']:fail('rollback close live generation invalid')
        archive_terminal(p,state,'rollback')
    finally:os.close(lease);os.close(root_fd)
def parser():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest='command',required=True);common=argparse.ArgumentParser(add_help=False);common.add_argument('--operations-root',required=True);common.add_argument('--restore-id',required=True)
    promote_parser=sub.add_parser('prepare',parents=[common])
    required=('target-backup-root','target-backup-name','target-session-secret-file','target-app-commit','target-release-manifest','target-image-archive','target-image-id','target-hermes-archive','target-schema-version','target-sqlite-version','new-session-secret-file','new-subscription-key-file','new-vapid-private-key-file','new-vapid-public-key-file','new-vapid-subject-file')
    for flag in required:promote_parser.add_argument(f'--{flag}',required=True)
    promote_parser.add_argument('--target-encryption-key-file');promote_parser.add_argument('--target-legacy-secret-key-file')
    for flag in ('target-subscription-key-file','target-vapid-private-key-file','target-vapid-public-key-file','target-vapid-subject-file'):promote_parser.add_argument(f'--{flag}')
    promote_parser.add_argument('--workspace',default='/workspace');sub.add_parser('activate',parents=[common]);recover_parser=sub.add_parser('recover',parents=[common]);recover_parser.add_argument('--decision',required=True,choices=['promote','rollback','abort-stage']);sub.add_parser('commit',parents=[common]);sub.add_parser('close-rollback',parents=[common]);return p
def main():
    a=parser().parse_args()
    if not NAME.fullmatch(a.restore_id):fail('invalid restore id')
    if a.command=='prepare':
        if bool(a.target_encryption_key_file)==bool(a.target_legacy_secret_key_file):fail('exactly one target CalDAV key')
        prepare(a)
    elif a.command=='activate':activate(a)
    elif a.command=='recover':recover(a)
    elif a.command=='commit':commit(a)
    else:close_rollback(a)
if __name__=='__main__':
    try:main()
    except Exception as error:print(f'ERROR: {error}',file=sys.stderr);sys.exit(64)
