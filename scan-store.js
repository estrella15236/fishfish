/* The local scan archive is independent of the three demonstration datasets. */
(()=>{
 let connection;
 function db(){
   return connection ||= new Promise((resolve,reject)=>{
    const request=indexedDB.open('fishledger-multiview-v1',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('scans',{keyPath:'id',autoIncrement:true});
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>resolve(request.result)
   })
 }
 async function action(key,value){
   const c=await db();
   return new Promise((resolve,reject)=>{
    const tx=c.transaction('scans',['getAll','count'].includes(key)?'readonly':'readwrite');
    const request=tx.objectStore('scans')[key](value);
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=()=>reject(tx.error)
   })
 }
 window.ScanArchive=action;
 const link=document.getElementById('scanArchive');
 if(link){
   const update=()=>action('count').then(n=>{link.textContent='Scan ledger ('+n+')';link.hidden=!n}).catch(()=>{link.hidden=true});
   update();window.addEventListener('pageshow',update);window.addEventListener('focus',update)
 }
})();
