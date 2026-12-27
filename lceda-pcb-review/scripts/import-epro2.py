"""Read an unencrypted V3 export. Only generated filenames reach disk."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

def convert(archive, dest):
    suffixes = {'SCH_PAGE': 'esch2', 'PCB': 'epcb2', 'FOOTPRINT': 'efoo2', 'DEVICE':'edev2'}
    counts = {}
    seen = set()
    with ZipFile(archive) as z:
        files = z.infolist()
        if len(files)>5000 or sum(f.file_size for f in files)>256*1024**2:
            raise ValueError('Archive exceeds limit')
        for f in files:
            name=f.filename.replace('\\','/')
            if f.flag_bits & 1 or ':' in name or name.startswith('/') or '..' in name.split('/'):
                raise ValueError('Encrypted or unsafe entry')
            if Path(name).suffix.lower() not in {'.epru','.esch2','.epcb2','.efoo2','.edev2'}:
                continue
            target=None
            with z.open(f) as stream:
                for line in stream:
                    if not line.strip():
                        continue
                    header,sep,body=line.partition(b'||')
                    if not sep:
                        raise ValueError('Expected V3 records')
                    if json.loads(header.decode('utf-8-sig'))['type']=='DOCHEAD':
                        record=json.loads(body.strip().removesuffix(b'|'))
                        kind=record['docType']
                        target=None
                        if kind in suffixes:
                            uid=record.get('uuid')
                            if not uid or (kind,uid) in seen:
                                raise ValueError('Missing or repeated document ID')
                            seen.add((kind,uid))
                            counts[kind]=counts.get(kind,0)+1
                            target=dest/f'{kind}-{counts[kind]}.{suffixes[kind]}'
                    if target:
                        with target.open('ab') as output:
                            output.write(line)
    if not (counts.keys() & {'SCH_PAGE','PCB'}):
        raise ValueError('No supported V3 documents')
    return counts

if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('archive',type=Path)
    cli.add_argument('--out',required=True,type=Path)
    args=cli.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        counts=convert(args.archive,Path(tmp))
        script=Path(__file__).with_name('extract-bundle.mjs')
        subprocess.run(['node',script,'--eprj3',tmp,'--out',args.out],check=True,stdout=subprocess.DEVNULL)
        meta=args.out/'meta.json'
        data=json.loads(meta.read_text(encoding='utf8'))
        data.update(projectName=args.archive.stem,projectPath=str(args.archive.resolve()),
                    archiveSha256=hashlib.sha256(args.archive.read_bytes()).hexdigest(),documents=counts)
        meta.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps(counts))

