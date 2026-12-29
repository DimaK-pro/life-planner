#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const RAW_TOKEN=/(?:^|[^0-9A-Fa-f])tt_[0-9A-Fa-f]{64}(?![0-9A-Fa-f])/g;
const NAMES=Object.freeze(['TUDUDI_SESSION_SECRET','ENCRYPTION_KEY','SECRET_KEY','WEB_PUSH_SUBSCRIPTION_KEY','WEB_PUSH_VAPID_PRIVATE_KEY','WEB_PUSH_VAPID_PUBLIC_KEY','WEB_PUSH_VAPID_SUBJECT','TUDUDI_USER_EMAIL','TUDUDI_USER_PASSWORD']);
const ASSIGNMENT=new RegExp("\\b("+NAMES.join("|")+")\\s*[:=]\\s*(?:\"([^\"\\r\\n]*)\"|'([^'\\r\\n]*)'|`([^`\\r\\n]*)`|([^\\s,;#}]+))",'g');
const NAMED_SCOPE=/^(?:backend\/(?!tests\/)|frontend\/|public\/|scripts\/|deploy\/|integrations\/|e2e\/|docs\/runbooks\/|[^/]+\.env$)/;
function literal(name,value){if(!value||value.includes('${')||/^\$[A-Za-z_{]/.test(value)||/^(?:process\.env|env\.|config\.)/.test(value)||/^(?:change-me(?:-.+)?|your[-_].+|example|fixture(?:-only)?|test(?:-only|-secret-.+|pass\d*)|password\d*|redacted|<[^>]+>)$/i.test(value)||/example\.(?:com|invalid|test)/i.test(value)||/^(?:\/|decoded\(|line\(|readChild\()/.test(value))return false;if(name==='TUDUDI_USER_EMAIL')return !/^test@/i.test(value)&&/^[^@\s]+@[^@\s]+$/.test(value);if(name==='TUDUDI_USER_PASSWORD')return value.length>=8;return value.length>=16;}
function findings(file,text){const rows=[],zeroToken=`tt_${'0'.repeat(64)}`;for(const match of text.matchAll(RAW_TOKEN))if(!match[0].includes(zeroToken))rows.push(`${file}:raw-purpose-token`);if(NAMED_SCOPE.test(file)){for(const match of text.matchAll(ASSIGNMENT)){const value=match.slice(2).find(item=>item!==undefined);if(literal(match[1],value))rows.push(`${file}:literal-secret:${match[1]}`);}}return [...new Set(rows)];}
function nul(value){return value.toString('utf8').split('\0').filter(Boolean);}
function readable(file,root){const absolute=path.join(root,file),st=fs.lstatSync(absolute);if(!st.isFile()||st.isSymbolicLink()||st.size>4*1024*1024)return null;const bytes=fs.readFileSync(absolute);return bytes.includes(0)?null:{file,text:bytes.toString('utf8')};}
function collectWorktree(root=process.cwd()){const files=[...new Set(nul(execFileSync('git',['ls-files','-co','--exclude-standard','-z'],{cwd:root})))];return files.map(file=>readable(file,root)).filter(Boolean);}
function collectIndex(root=process.cwd()){return nul(execFileSync('git',['ls-files','-z'],{cwd:root})).map(file=>{const bytes=execFileSync('git',['show',`:${file}`],{cwd:root,maxBuffer:5*1024*1024});return bytes.includes(0)||bytes.length>4*1024*1024?null:{file,text:bytes.toString('utf8')};}).filter(Boolean);}
function scan(entries){return entries.flatMap(({file,text})=>findings(file,text));}
if(require.main===module){const entries=process.argv.includes('--index')?collectIndex():collectWorktree(),found=scan(entries);if(found.length){process.stderr.write(`${found.join('\n')}\n`);process.exit(1);}process.stdout.write(`${process.argv.includes('--index')?'index':'worktree'} secret scan passed\n`);}
module.exports={findings,scan,collectWorktree,collectIndex};
