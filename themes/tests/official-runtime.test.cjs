const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {powershellJson}=require('../codex/official-runtime.cjs')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const {getProcesses,startPackaged,launchWithEnvironment}=require('../codex/theme-launcher.cjs')
const windowsOnly={skip:process.platform!=='win32'}

test('Windows PowerShell serializes null and empty pipeline results as JSON null',windowsOnly,async()=>{
  for(const source of ['$null','@()','return','@(1) | Where-Object { $_ -eq 2 }']) {
    assert.equal(await powershellJson(source),null,source)
  }
})

test('Windows PowerShell JSON preserves values and Unicode and propagates script errors',windowsOnly,async()=>{
  for(const [source,expected] of [
    ['$false',false],['0',0],["''",''],['1,2',[1,2]],
    ['[pscustomobject]@{profile=$env:CLOSURE_TEST_PROFILE;enabled=$true}',{profile:'C:\\用户\\Codex profile',enabled:true}],
  ]) {
    assert.deepEqual(await powershellJson(source,{CLOSURE_TEST_PROFILE:'C:\\用户\\Codex profile'}),expected)
  }
  await assert.rejects(powershellJson("throw '目录不可用'",{},'启动 Codex'), {message:'启动 Codex失败：目录不可用'})
})

test('process discovery returns an empty list when no Codex process matches',windowsOnly,async()=>{
  const executable=`C:\\closure-no-such-codex-${randomUUID()}.exe`
  assert.deepEqual(await getProcesses({executable}),[])
})

test('direct launch preserves the original home, profile and arguments on Windows',windowsOnly,t=>checkLaunch(t,{}))

test('external executables stay outside the Codex package and retain launch settings',windowsOnly,async t=>{
  const pkg=await powershellJson(`
    $p=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
    if($p){[pscustomobject]@{family=$p.PackageFamilyName;fullName=$p.PackageFullName;appId='App'}}
  `)
  if(!pkg)return t.skip('Store Codex is not installed')
  await checkLaunch(t,pkg)
})

// Use a real Store executable inside its package without restarting the user's Codex.
test('Store app keeps its identity while its external child has none',windowsOnly,async t=>{
  const pkg=await powershellJson(`
    $p=Get-AppxPackage -Name Microsoft.PowerShell | Select-Object -First 1
    if($p){
      $app=(Get-AppxPackageManifest -Package $p.PackageFullName).Package.Applications.Application |
        Where-Object { $_.Executable -eq 'pwsh.exe' } | Select-Object -First 1
      if($app){[pscustomobject]@{family=$p.PackageFamilyName;fullName=$p.PackageFullName;appId=$app.Id;executable=(Join-Path $p.InstallLocation $app.Executable)}}
    }
  `)
  if(!pkg)return t.skip('Store PowerShell is not installed')
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'closure-msix-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const identity=`
    Add-Type -TypeDefinition 'public class PackageProbe {
      [System.Runtime.InteropServices.DllImport("kernel32.dll")]
      public static extern System.IntPtr GetConsoleWindow();
      [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
      public static extern int GetCurrentPackageFullName(ref int size, System.Text.StringBuilder name);
    }'
    $name=[System.Text.StringBuilder]::new(512)
    $length=$name.Capacity
    $status=[PackageProbe]::GetCurrentPackageFullName([ref]$length,$name)
  `
  const encoded=script=>Buffer.from(script,'utf16le').toString('base64')
  const child=encoded(identity+`
    [IO.File]::WriteAllText((Join-Path $env:CODEX_HOME 'child.txt'),[string]$status)
  `)
  const main=encoded(identity+`
    [IO.File]::WriteAllText((Join-Path $env:CODEX_HOME 'console.txt'),[PackageProbe]::GetConsoleWindow().ToString())
    [IO.File]::WriteAllText((Join-Path $env:CODEX_HOME 'main.txt'),$name.ToString())
    $exe=Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
    Start-Process -FilePath $exe -WindowStyle Hidden -Wait -ArgumentList '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${child}'
  `)
  await launchWithEnvironment(pkg,root,root,'-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+main)
  assert.equal(await waitForText(root,'child.txt'),'15700') // APPMODEL_ERROR_NO_PACKAGE
  assert.equal(await waitForText(root,'main.txt'),pkg.fullName)
  if(process.env.CLOSURE_PACKAGE_HELPER)assert.equal(await waitForText(root,'console.txt'),'0')
})

async function waitForText(root,file) {
  for(let n=0;n<150;n++){
    const value=await fs.readFile(path.join(root,file),'utf8').catch(error=>{
      if(error.code!=='ENOENT')throw error
    })
    if(value)return value
    await delay(50)
  }
  assert.fail('Timed out reading '+file)
}

async function checkLaunch(t,pkg){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'closure-codex-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
  const profile=path.join(root,'用户 配置')
  const executable=path.join(root,'主题 启动测试.exe')
  await fs.mkdir(profile)
  await powershellJson(`
    Add-Type -OutputAssembly $env:TEST_EXE -OutputType WindowsApplication -TypeDefinition @'
using System;
using System.IO;
public class ThemeLaunchTest {
  [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  static extern int GetCurrentPackageFullName(ref int length, System.Text.StringBuilder name);
  static string Identity() {
    var name = new System.Text.StringBuilder(512);
    int length = name.Capacity;
    int result = GetCurrentPackageFullName(ref length, name);
    return result == 0 ? name.ToString() : "error:" + result;
  }
  public static void Main(string[] args) {
    var root = AppDomain.CurrentDomain.BaseDirectory;
    File.WriteAllText(Path.Combine(root, "identity.txt"), Identity());
    File.WriteAllLines(Path.Combine(root, "env.txt"), new string[]{
      Environment.GetEnvironmentVariable("CODEX_HOME"),
      Environment.GetEnvironmentVariable("CODEX_ELECTRON_USER_DATA_PATH")
    });
    File.WriteAllLines(Path.Combine(root, "args.txt"), args);
  }
}
'@
  `,{TEST_EXE:executable})
  await startPackaged({...pkg,executable},profile,root,19339)
  const args=await waitForText(root,'args.txt')
  assert.deepEqual(args.trim().split(/\r?\n/),['--remote-debugging-address=127.0.0.1','--remote-debugging-port=19339','--user-data-dir='+profile])
  const read=name=>fs.readFile(path.join(root,name+'.txt'),'utf8')
  if(pkg.fullName){
    // APPMODEL_ERROR_NO_PACKAGE. The launched external tool has its own identity.
    assert.equal(await read('identity'),'error:15700')
  }
  assert.deepEqual((await read('env')).trim().split(/\r?\n/),[root,profile])
}

test('state replacement retries Windows sharing errors and cleans up on failure',async t=>{
  const {writeJson}=require('../codex/official-runtime.cjs')
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'closure-state-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const file=path.join(root,'state.json')
  await writeJson(file,1)
  let calls=0
  await writeJson(file,2,{...fs,async rename(from,to){
    assert.equal(await fs.readFile(file,'utf8'),'1')
    if(++calls<3)throw Object.assign(new Error(),{code:'EPERM'})
    return fs.rename(from,to)
  }})
  assert.equal(calls,3)
  await assert.rejects(writeJson(file,3,{...fs,async rename(){throw new Error('failed')}}),/failed/)
  assert.equal(await fs.readFile(file,'utf8'),'2')
  assert.deepEqual(await fs.readdir(root),['state.json'])
})
