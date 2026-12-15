export const HEADER=32, FRAMES=960, RATE=48000, BYTES=HEADER+FRAMES*8;
export function frame(payload,seq,index){
 if(payload.byteLength!==FRAMES*8) throw Error('payload size');
 const out=new Uint8Array(BYTES),v=new DataView(out.buffer);
 v.setUint32(0,0x4d4f4444);v.setUint8(4,1);v.setUint8(5,1);v.setUint8(6,2);
 v.setUint32(8,RATE,true);v.setUint32(12,seq,true);v.setBigUint64(16,BigInt(index),true);
 v.setUint32(24,FRAMES,true);v.setUint32(28,payload.byteLength,true);
 out.set(new Uint8Array(payload.buffer,payload.byteOffset,payload.byteLength),HEADER);return out;
}
export function parse(b){
 if(b.byteLength!==BYTES)throw Error('frame size');
 const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
 if(v.getUint32(0)!==0x4d4f4444||v.getUint8(4)!==1||v.getUint8(5)!==1||v.getUint8(6)!==2||v.getUint8(7)!==0||v.getUint32(8,true)!==RATE||v.getUint32(24,true)!==FRAMES||v.getUint32(28,true)!==FRAMES*8)throw Error('invalid header');
 return {seq:v.getUint32(12,true),index:v.getBigUint64(16,true),payload:b.subarray(HEADER)};
}
