import type {bindRange} from "./date-range";

export function bindWeeklyPan(root:HTMLElement,range:ReturnType<typeof bindRange>,draw:(from:number,to:number)=>void){
  let drag:{id:number,x:number,width:number}|undefined;
  let pending=0,frame=0,remainder=0;

  function width(target:EventTarget|null){
    const plot=(target as Element).closest(".quota-chart, .notice");
    if(!plot)return 0;
    if(root.dataset.pannable!=="true")return 0;
    // The SVG may be letterboxed inside a wide panel.
    const matrix=plot.querySelector("svg")?.getScreenCTM();
    return matrix?886*matrix.a:plot.clientWidth;
  }
  function move(pixels:number,size:number){
    pending+=pixels/size;
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      // Use the rendered bounds, including the rounded edges of All time.
      const from=Number(root.dataset.start),to=Number(root.dataset.end);
      const offset=pending*(to-from)+remainder;
      const delta=Math.round(offset);
      pending=0;
      if(!Number.isFinite(to-from)||to<=from)return;
      remainder=offset-delta;
      if(!delta)return;
      const next=range.pan(delta,{from,to});
      if(next)draw(next.from,next.to);
    });
  }
  root.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return;
    const size=width(e.target);
    if(!size)return;
    root.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,width:size};
  };
  root.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const delta=drag.x-e.clientX;
    if(!root.dataset.dragging){
      if(Math.abs(delta)<3)return;
      root.dataset.dragging="true";
    }
    drag.x=e.clientX;
    move(delta,drag.width);
  };
  root.onpointerup=root.onpointercancel=root.onlostpointercapture=e=>{
    if(drag?.id!==e.pointerId)return;
    drag=undefined;
    delete root.dataset.dragging;
  };
  root.onwheel=e=>{
    if(e.ctrlKey||e.metaKey||drag)return;
    const delta=e.shiftKey?(e.deltaX||e.deltaY):Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:0;
    if(!delta)return;
    const size=width(e.target);
    if(!size)return;
    e.preventDefault();
    move(delta*(e.deltaMode===1?16:e.deltaMode===2?size:1),size);
  };
}
