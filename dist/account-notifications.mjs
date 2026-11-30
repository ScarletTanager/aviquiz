// Notifications contain no credentials or identity. The server remains authoritative.
export const ACCOUNT_SIGNAL_KEY='aviquiz:account-signal:v1';
export function accountNotifications(win,onChange){
 let closed=false,channel;const seen=new Set();
 function receive(value){
  if(closed||value?.v!==1||value.type!=='changed'||typeof value.id!=='string'||!/^[a-f0-9-]{36}$/.test(value.id)||seen.has(value.id))return;
  seen.add(value.id);if(seen.size>64)seen.delete(seen.values().next().value);onChange();
 }
 try{if(typeof win.BroadcastChannel==='function'){channel=new win.BroadcastChannel('aviquiz-account');channel.onmessage=event=>receive(event.data);}}catch{}
 const storage=event=>{if(event.key!==ACCOUNT_SIGNAL_KEY||typeof event.newValue!=='string'||event.newValue.length>160)return;try{receive(JSON.parse(event.newValue));}catch{}};
 win.addEventListener('storage',storage);
 return {
  publish(){
   if(closed)return;const message={v:1,type:'changed',id:crypto.randomUUID()};seen.add(message.id);
   try{channel?.postMessage(message);}catch{}
   // Fallback for browsers without BroadcastChannel. Remove immediately; even a
   // crash leaves only a random notification nonce, never login/account data.
   try{win.localStorage.setItem(ACCOUNT_SIGNAL_KEY,JSON.stringify(message));win.localStorage.removeItem(ACCOUNT_SIGNAL_KEY);}catch{}
  },
  close(){closed=true;win.removeEventListener('storage',storage);channel?.close();}
 };
}
