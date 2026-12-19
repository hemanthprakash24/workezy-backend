// Explicit manual synthetic canary. No documents, candidate records or storage writes.
require('dotenv').config({quiet:true})
const {S3Client,HeadBucketCommand}=require('@aws-sdk/client-s3')
const env=process.env
const prompt='Return only JSON with employer and role from this fictional CV: Harbor Example Ltd | Archivist | April 2020 to June 2022.'
async function ai(label,url,body,headers={}){
  try{
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(30000),redirect:'error'})
    if(!r.ok){
      const err=await r.json().catch(()=>({}))
      console.log(label,r.status,String(err.error?.code||'unknown').replace(/[^\w-]/g,'').slice(0,45))
      return
    }
    const data=await r.json()
    const v=JSON.parse(data.response||data.choices[0].message.content)
    console.log(label,r.status,v.role==='Archivist'&&v.employer==='Harbor Example Ltd'?'matched':'mismatch')
  }catch(e){console.log(label,e.cause?.code||e.name)}
}
async function storage(){
  try{
    if(!/^https:\/\/s3[.][a-z0-9-]+[.]backblazeb2[.]com\/?$/.test(env.B2_ENDPOINT))return console.log('B2 endpoint unavailable')
    const client=new S3Client({region:env.B2_REGION,endpoint:env.B2_ENDPOINT,maxAttempts:1,credentials:{accessKeyId:env.B2_KEY_ID,secretAccessKey:env.B2_APPLICATION_KEY}})
    const r=await client.send(new HeadBucketCommand({Bucket:env.B2_BUCKET_NAME}),{abortSignal:AbortSignal.timeout(15000)})
    console.log('B2 read-only',r.$metadata.httpStatusCode)
  }catch(e){console.log('B2 read-only',e.$metadata?.httpStatusCode||e.code||e.name)}
}
if(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(env.OLLAMA_BASE_URL))ai('ollama',env.OLLAMA_BASE_URL+'/api/generate',{model:env.OLLAMA_MODEL,prompt,format:'json',stream:false})
else console.log('Ollama local endpoint unavailable')
if(env.GROQ_API_KEY)for(const model of ['openai/gpt-oss-20b'])ai('groq '+model,'https://api.groq.com/openai/v1/chat/completions',{model,messages:[{role:'user',content:prompt}],response_format:{type:'json_object'}},{Authorization:'Bearer '+env.GROQ_API_KEY})
storage()
