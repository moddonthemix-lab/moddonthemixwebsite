class Capture extends AudioWorkletProcessor {
 constructor(){super();this.buf=new ArrayBuffer(7680);this.view=new DataView(this.buf);this.n=0;this.credits=4;this.failed=false;this.port.onmessage=e=>{if(e.data==='credit')this.credits++}}
 process(inputs){const a=inputs[0];if(!a?.length)return true;if(a.length!==2){if(!this.failed)this.port.postMessage('Stereo input required');this.failed=true;return true}if(this.failed)return true;
 for(let i=0;i<a[0].length;i++){this.view.setFloat32(this.n*8,a[0][i],true);this.view.setFloat32(this.n*8+4,a[1][i],true);if(++this.n===960){if(!this.credits){this.failed=true;this.port.postMessage('Capture queue overflow');return true}this.credits--;this.port.postMessage(this.buf,[this.buf]);this.buf=new ArrayBuffer(7680);this.view=new DataView(this.buf);this.n=0}}return true}
}registerProcessor('modd-capture',Capture);
