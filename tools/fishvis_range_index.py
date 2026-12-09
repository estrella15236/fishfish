"""Build the FishVIS image ZIP central-directory index via HTTP Range."""
import json, struct, sys
from pathlib import Path
import httpx
URL='https://zenodo-rdm.web.cern.ch/api/records/21682300/files/images-2mp-rectified.zip/content'
SIZE=9134813243
OUT=Path('D:/fishfish/validation-data/fishvis/image-zip-index.json')
def fetch(start,end):
    r=httpx.get(URL,headers={'Range':f'bytes={start}-{end}'},timeout=120,follow_redirects=True)
    if r.status_code!=206: raise RuntimeError(f'range {r.status_code}')
    return r.content
tail=fetch(SIZE-65536,SIZE-1)
pos=tail.rfind(b'PK\x06\x06')
if pos<0: raise RuntimeError('no zip64 eocd')
end=struct.unpack_from('<4sQHHIIQQQQ',tail,pos)
total,cd_size,cd_offset=end[-3:]
print('entries',total,'cd_size',cd_size,'cd_offset',cd_offset,flush=True)
content=fetch(cd_offset,cd_offset+cd_size-1)
entries=[]; pos=0
while pos<len(content):
    fields=struct.unpack_from('<4s6H3I5H2I',content,pos)
    if fields[0]!=b'PK\x01\x02': raise RuntimeError('bad cd sig')
    name_len,extra_len,comment_len=fields[10:13]
    name=content[pos+46:pos+46+name_len].decode('utf-8')
    extra=content[pos+46+name_len:pos+46+name_len+extra_len]
    size,comp,offset=fields[9],fields[8],fields[16]
    ep=0
    while ep+4<=len(extra):
        kind,length=struct.unpack_from('<HH',extra,ep); data=extra[ep+4:ep+4+length]
        if kind==1:
            q=0
            if size==0xFFFFFFFF: size=struct.unpack_from('<Q',data,q)[0]; q+=8
            if comp==0xFFFFFFFF: comp=struct.unpack_from('<Q',data,q)[0]; q+=8
            if offset==0xFFFFFFFF: offset=struct.unpack_from('<Q',data,q)[0]
        ep+=4+length
    entries.append({'name':name,'offset':offset,'compressed_size':comp,'size':size,'compression':fields[4],'crc32':fields[7]})
    pos+=46+name_len+extra_len+comment_len
OUT.write_text(json.dumps({'url':URL,'size':SIZE,'entries':entries},ensure_ascii=False))
print('saved',OUT,'entries',len(entries))
