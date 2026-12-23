import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,chmodSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {connect} from 'node:net';
import {createServer} from 'node:tls';
import {DatabaseSync} from 'node:sqlite';
import {X509Certificate,createHash} from 'node:crypto';

export function prepareTestChromeProfile(directory,ca){
 if(existsSync(directory))throw Error('new isolated Chrome profile required');
 const certificate=new X509Certificate(readFileSync(ca));if(!certificate.ca)throw Error('test CA required');
 mkdirSync(directory,{mode:0o700});const folder=join(directory,'Default');mkdirSync(folder,{mode:0o700});const path=join(folder,'ServerCertificate'),database=new DatabaseSync(path);
 try{
  database.exec('CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY,value LONGVARCHAR); CREATE TABLE certificates(sha256hash_hex TEXT PRIMARY KEY,der_cert BLOB NOT NULL,trust_settings BLOB NOT NULL);');
  const meta=database.prepare('INSERT INTO meta(key,value) VALUES(?,?)');for(const [k,v] of [['mmap_status','-1'],['version','1'],['last_compatible_version','1']])meta.run(k,v);
  // Chromium CertificateMetadata.trust.trust_type = TRUSTED (field 1/field 1/enum 3).
  database.prepare('INSERT INTO certificates(sha256hash_hex,der_cert,trust_settings) VALUES(?,?,?)').run(createHash('sha256').update(certificate.raw).digest('hex'),certificate.raw,Buffer.from('0a020803','hex'));
 }finally{database.close();}
 chmodSync(path,0o600);
}

export function makeTestPki(directory){
 const ca=join(directory,'ca.pem'),ca_key=join(directory,'ca-key.pem'),cert=join(directory,'server.pem'),key=join(directory,'server-key.pem'),csr=join(directory,'server.csr');
 if(!existsSync(directory)||[ca,ca_key,cert,key,csr].some(existsSync))throw Error('new private PKI directory required');
 chmodSync(directory,0o700);
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',ca_key,'-out',ca,'-subj','/CN=Purity isolated browser test CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'],{stdio:'ignore'});
 execFileSync('openssl',['req','-new','-newkey','rsa:2048','-nodes','-keyout',key,'-out',csr,'-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:*.purity-swap.test,DNS:purity-swap.test','-addext','basicConstraints=critical,CA:FALSE','-addext','extendedKeyUsage=serverAuth'],{stdio:'ignore'});
 execFileSync('openssl',['x509','-req','-in',csr,'-CA',ca,'-CAkey',ca_key,'-CAcreateserial','-out',cert,'-days','1','-copy_extensions','copy'],{stdio:'ignore'});
 chmodSync(key,0o600);chmodSync(ca_key,0o600);return {ca,ca_key,cert,key};
}

export async function startTlsProxy(target,pki,port=0){
 if(target?.host!=='127.0.0.1'||!Number.isSafeInteger(target.port)||target.port<1||target.port>65535)throw Error('loopback TLS fixture upstream required');
 if(!Number.isSafeInteger(port)||port<0||port>65535)throw Error('invalid local TLS fixture port');
 const sockets=new Set(),server=createServer({key:readFileSync(pki.key),cert:readFileSync(pki.cert),minVersion:'TLSv1.2'},socket=>{
  const upstream=connect(target.port,target.host);sockets.add(socket);sockets.add(upstream);
  socket.pipe(upstream).pipe(socket);socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());
  socket.on('close',()=>{sockets.delete(socket);upstream.destroy();});upstream.on('close',()=>{sockets.delete(upstream);socket.destroy();});
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 return {port:server.address().port,async close(){for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));}};
}
