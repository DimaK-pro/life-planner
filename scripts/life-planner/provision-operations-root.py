#!/usr/bin/env python3
import os,uuid
def write_all(fd,data):
    view=memoryview(data)
    while view:
        count=os.write(fd,view)
        if count<=0:raise RuntimeError('short write')
        view=view[count:]
root=os.open('/operations',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
try:
    operations_marker=os.open('.life-planner-operations-root',os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=root)
    try:write_all(operations_marker,b'life-planner-operations-root-v1\n');os.fsync(operations_marker)
    finally:os.close(operations_marker)
    for name in ('live-instance','backups','restore-drills','recovery-retention','secrets'):os.mkdir(name,0o700,dir_fd=root)
    live=os.open('live-instance',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=root)
    try:os.mkdir('uploads',0o700,dir_fd=live);os.fsync(live)
    finally:os.close(live)
    entries=(('backups','.life-planner-backup-root',b'life-planner-backup-root-v3\n'),('restore-drills','.life-planner-restore-root',b'life-planner-restore-root-v3\n'),('.','life-planner-writer.lease',(str(uuid.uuid4())+'\n').encode()),('recovery-retention','.life-planner-backup-root',b'life-planner-backup-root-v3\n'))
    for directory,name,data in entries:
        parent=os.dup(root) if directory=='.' else os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=root)
        try:
            target=os.open(name,os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=parent)
            try:write_all(target,data);os.fsync(target)
            finally:os.close(target)
            os.fsync(parent)
        finally:os.close(parent)
    os.fsync(root)
finally:os.close(root)
