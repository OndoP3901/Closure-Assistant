// Windows readers can briefly prevent replacement. Never truncate the live file.
async function writeJson(file,value,io=require('node:fs/promises')) {
  const temporary=file+'.'+require('node:crypto').randomUUID()+'.tmp'
  try {
    await io.writeFile(temporary,JSON.stringify(value,null,2),{flag:'wx'})
    for(let attempt=0;;attempt++) {
      try {return await io.rename(temporary,file)}
      catch(error) {
        if(attempt>=5 || !['EPERM','EACCES','EBUSY'].includes(error.code))throw error
        await new Promise(resolve=>setTimeout(resolve,20*2**attempt))
      }
    }
  } catch(error) {
    await io.unlink(temporary).catch(()=>{})
    throw error
  }
}

module.exports = { writeJson }
