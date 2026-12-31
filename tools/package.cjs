'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname,'..');
const extension = path.join(root,'extension');
const version = require('../extension/manifest.json').version;
if (!/^\d+\.\d+\.\d+$/.test(version) || require('../package.json').version !== version) {
  throw Error('Check manifest and package versions');
}
const runtimeFiles = [
  'manifest.json','worker.js','monitor.js','inspect.js','shared.js','tracker.js','bridge.js','beacon.js',
  'popup.html','popup.js','panel.js','style.css','demo.html','demo.js','demo.css',
  'icons/mark.svg','icons/alert.svg','icons/watch.svg',
  'icons/16.png','icons/32.png','icons/48.png','icons/128.png'
];
const notices = ['LICENSE', 'PRIVACY.md'];
const sourceFiles = [
  ...runtimeFiles.map(name => 'extension/'+name), ...notices, 'README.md','CONTRIBUTING.md','SECURITY.md',
  '.gitignore','.gitattributes','.github/workflows/check.yml','.github/ISSUE_TEMPLATE/bug_report.md',
  '.github/pull_request_template.md','package.json','tools/local-demo.cjs','tools/browser-check.cjs',
  'tools/package.cjs','tools/build.cjs','src/monitor.js','src/beacon.js','test/matcher.test.cjs','test/extension.test.cjs'
];
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'formcanary-release-'));
const dist = path.join(root,'dist');
const outputs = [];
fs.mkdirSync(dist,{recursive:true});
try {
  for (const [label,files] of [['chrome',[...runtimeFiles,...notices]],['source',sourceFiles]]) {
    const output = 'formcanary-'+label+'-'+version+'.zip';
    const staging = path.join(temp,label);
    for (const file of files) {
      const base = label === 'chrome' && !notices.includes(file) ? extension : root;
      const src=path.join(base,file);
      const dest=path.join(staging,file);
      if (!fs.lstatSync(src).isFile()) throw Error('Unexpected file type '+file);
      fs.mkdirSync(path.dirname(dest), {recursive:true});
      fs.copyFileSync(src,dest);
      fs.chmodSync(dest,0o644);
      fs.utimesSync(dest,new Date('2000-01-01T00:00:00Z'),new Date('2000-01-01T00:00:00Z'));
    }
    execFileSync('zip',['-X','-q',path.join(temp,output),...files.sort()],{
      cwd:staging,env:{...process.env,TZ:'UTC',ZIPOPT:''}
    });
    fs.copyFileSync(path.join(temp,output),path.join(dist,output));
    outputs.push(output);
    console.log('dist/'+output+' ('+files.length+' files)');
  }
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}

// One downloadable HTML file for evaluating the matcher without installing
// anything. Bundle exactly the demo sources and restrict scripts to their hashes.
const file = name => fs.readFileSync(path.join(extension,name),'utf8');
const inlineArt = source => source.replace(/icons\/(watch|mark|alert)\.svg/g, name =>
  'data:image/svg+xml;base64,' + Buffer.from(file(name)).toString('base64'));
const hashes = [];
const html = file('demo.html')
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_,name) => '<style>'+file(name)+'</style>')
  .replace(/<script src="([^"]+)" defer><\/script>/g,'')
  .replace('</body>',() => {
    const scripts = [...file('demo.html').matchAll(/<script src="([^"]+)" defer><\/script>/g)];
    return scripts.map(([,name]) => {
      const js = inlineArt(file(name)).replace(/\r\n/g,'\n');
      if (/<\/script/i.test(js)) throw Error('Script cannot be safely inlined');
      hashes.push("'sha256-" + createHash('sha256').update(js).digest('base64') + "'");
      return '<script>'+js+'</script>';
    }).join('\n')+'\n</body>';
  })
  .replace(/content="default-src [^"]+"/, 'content="default-src \'none\'; connect-src \'none\'; script-src '+hashes.join(' ')+'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"');
const license = fs.readFileSync(path.join(root,'LICENSE'),'utf8');
if (license.includes('--')) throw Error('Cannot include the license in an HTML comment');
fs.writeFileSync(path.join(dist,'formcanary-demo.html'),inlineArt(html)+'\n<!--\n'+license+'-->\n');
outputs.push('formcanary-demo.html');
console.log('dist/formcanary-demo.html (self-contained)');

// Hash only the current build, even if dist/ contains older releases.
const sums = outputs.sort().map(name => {
  const hash = createHash('sha256').update(fs.readFileSync(path.join(dist,name))).digest('hex');
  return hash + '  ' + name + '\n';
});
fs.writeFileSync(path.join(dist,'SHA256SUMS'),sums.join(''));
console.log('dist/SHA256SUMS');
