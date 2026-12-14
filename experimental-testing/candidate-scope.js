"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),{minimatch}=require('minimatch');
// The project's own ignore rules are evidence about newly produced files.
// Existing project files and directories merely named dist/build remain usable.
async function classifyDiff(sourceRoot,diff){let rules=[];try{rules=(await fs.readFile(path.join(sourceRoot,'.gitignore'),'utf8')).split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));}catch(error){if(error.code!=='ENOENT')throw error;}
 return diff.map(change=>{let ignored=false;for(let rule of rules){const negate=rule.startsWith('!');if(negate)rule=rule.slice(1);rule=rule.replace(/^\//,'');const directory=rule.endsWith('/');rule=rule.replace(/\/$/,'');if(minimatch(change.path,rule,{dot:true,matchBase:!rule.includes('/')})||directory&&minimatch(change.path,rule+'/**',{dot:true}))ignored=!negate;}
  const metadata=change.path==='.git'||change.path.startsWith('.git/'),derived=!change.beforeHash&&ignored,category=metadata?'repository-metadata':derived?'generated':'solution';return {...change,category,selected:!metadata&&!derived,reason:metadata?'Служебные данные репозитория.':derived?'Новый файл исключён правилами .gitignore исходного проекта.':'Изменение проекта; проверьте перед применением.'};
 });
}
module.exports={classifyDiff};
