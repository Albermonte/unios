"""Mount one sparse, gzip-backed disk for the Linux firmware preparation tool."""
import errno
import gzip
import json
import os
import stat
import sys
import time
from collections import OrderedDict
from pathlib import Path

import llfuse

BLOCK = 1024 * 1024


class Disk(llfuse.Operations):
    def __init__(self, directory, size):
        super().__init__()
        self.directory = directory
        self.size = size
        self.pages = OrderedDict()
        self.dirty = set()
        self.started = time.time_ns()

    def path(self, index):
        return self.directory / f'{index:08x}.gz'

    def save(self, index):
        if index not in self.dirty:
            return
        data = self.pages[index]
        path = self.path(index)
        if data.count(0) == len(data):
            path.unlink(missing_ok=True)
        else:
            tmp = path.with_suffix('.tmp')
            tmp.write_bytes(gzip.compress(data, compresslevel=1, mtime=0))
            tmp.replace(path)
        self.dirty.remove(index)

    def page(self, index):
        if index in self.pages:
            self.pages.move_to_end(index)
            return self.pages[index]
        if len(self.pages) >= 128:
            oldest = next(iter(self.pages))
            self.save(oldest)
            del self.pages[oldest]
        path = self.path(index)
        try:
            page = bytearray(gzip.decompress(path.read_bytes()))
        except FileNotFoundError:
            page = bytearray(BLOCK)
        if len(page) != BLOCK:
            raise llfuse.FUSEError(errno.EIO)
        self.pages[index] = page
        return page

    def getattr(self, inode, ctx=None):
        if inode not in (1, 2):
            raise llfuse.FUSEError(errno.ENOENT)
        a = llfuse.EntryAttributes()
        a.st_ino = inode
        a.st_mode = (stat.S_IFDIR | 0o700) if inode == 1 else (stat.S_IFREG | 0o600)
        a.st_nlink = 2 if inode == 1 else 1
        a.st_size = 0 if inode == 1 else self.size
        a.st_uid, a.st_gid = os.getuid(), os.getgid()
        a.st_atime_ns = a.st_mtime_ns = a.st_ctime_ns = self.started
        a.attr_timeout = a.entry_timeout = 60
        return a

    def lookup(self, parent_inode, name, ctx=None):
        if parent_inode != 1 or name != b'disk':
            raise llfuse.FUSEError(errno.ENOENT)
        return self.getattr(2)

    def opendir(self, inode, ctx):
        return inode

    def readdir(self, fh, off):
        if off == 0:
            yield b'disk', self.getattr(2), 1

    def open(self, inode, flags, ctx):
        return inode

    def read(self, fh, offset, size):
        end = min(offset + size, self.size)
        data = bytearray()
        while offset < end:
            index, start = divmod(offset, BLOCK)
            count = min(BLOCK-start, end-offset)
            data.extend(self.page(index)[start:start+count])
            offset += count
        return bytes(data)

    def write(self, fh, offset, buf):
        if offset + len(buf) > self.size:
            raise llfuse.FUSEError(errno.ENOSPC)
        pos = 0
        while pos < len(buf):
            index, start = divmod(offset+pos, BLOCK)
            count = min(BLOCK-start, len(buf)-pos)
            self.page(index)[start:start+count] = buf[pos:pos+count]
            self.dirty.add(index)
            pos += count
        return len(buf)

    def fsync(self, fh, datasync):
        for index in list(self.dirty):
            self.save(index)

    def flush(self, fh):
        self.fsync(fh, False)

    def release(self, fh):
        self.fsync(fh, False)


if __name__ == '__main__':
    directory, mount, size_text = sys.argv[1:]
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    size = int(size_text)
    manifest = directory/'disk.json'
    layout = {'version': 1, 'size': size, 'chunkBytes': BLOCK}
    if manifest.exists():
        if json.loads(manifest.read_text()) != layout:
            raise ValueError('Existing disk geometry differs')
    else:
        manifest.write_text(json.dumps(layout)+'\n')
    disk = Disk(directory, size)
    llfuse.init(disk, mount, {'fsname=unios-image', 'default_permissions', 'big_writes'})
    try:
        llfuse.main(workers=1)
    finally:
        disk.fsync(2, False)
        llfuse.close()
