import type {Plugin,Connect} from "vite";
import {indexURL,bulletins,type Bulletin} from "./idsp";
export function idspPlugin():Plugin{
  let latest:Bulletin[]=[];
  let next=0,checked=0,failed=false;
  let pending:Promise<void>|undefined;
  async function update(){
    try{
      const response=await fetch(indexURL,{signal:AbortSignal.timeout(18000),redirect:"error"});
      if(!response.ok)throw Error();
      const data=bulletins(await response.text());
      if(!data.length)throw Error();
      latest=data.slice(0,5);
      checked=Date.now();
      failed=false;
    }catch{failed=true}
    next=Date.now()+(failed?600000:21600000);
  }
  const install=(server:{middlewares:Connect.Server})=>{
    server.middlewares.use("/idsp-weekly",async(req,res)=>{
      if(req.method!=="GET"){res.statusCode=405;res.end();return}
      if(!pending && Date.now()>=next)pending=update().finally(()=>{pending=undefined});
      await pending;
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify({latest,checked,failed}));
    });
  };
  return {name:"idsp-weekly",configureServer:install,configurePreviewServer:install};
}
