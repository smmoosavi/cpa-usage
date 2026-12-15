import {zone,weekStart} from "./calendar";
export const $=(id:string)=>document.getElementById(id) as any;
export const full=(value:number)=>new Intl.NumberFormat(undefined,{maximumFractionDigits:0}).format(value);
export const compact=(value:number)=>new Intl.NumberFormat(undefined,{notation:"compact",maximumFractionDigits:1}).format(value);
export {instant} from "./calendar";
export const seconds=(value:number|null)=>value===null?"—":`${(value/1000).toFixed(2)} s`;
export const percent=(value:number)=>`${(value*100).toFixed(1)}%`;
// Keep report charts stable as observations arrive: account, window length, scope.
export function reportOrder(a:{name:string;account:string;kind:string;scope?:string},b:{name:string;account:string;kind:string;scope?:string}){
  const rank=(kind:string)=>({"5-hour":0,weekly:1,monthly:2}[kind]??3);
  return a.name.localeCompare(b.name)||a.account.localeCompare(b.account)||rank(a.kind)-rank(b.kind)||a.kind.localeCompare(b.kind)||(a.scope??"main").localeCompare(b.scope??"main");
}
export const make=(tag:string,text?:string,className?:string):any=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
export const svgNode=(tag:string,attrs:Record<string,any>={},text?:string):any=>{const node=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [key,value]of Object.entries(attrs))node.setAttribute(key,String(value));if(text!==undefined)node.textContent=text;return node;};
export function options(id:string,items:{value:string;label:string}[],all:string){
  const select=$(id),current=select.value;
  const values=[{value:"",label:all},...items];
  if(current&&!values.some(item=>item.value===current))values.push({value:current,label:current});
  if(JSON.stringify([...select.options].map((item:any)=>({value:item.value,label:item.textContent})))===JSON.stringify(values))return;
  select.replaceChildren(...values.map(item=>{const option=make("option",item.label);option.value=item.value;return option;}));select.value=current;
}
export function cards(id:string,values:[string,string,string?][]){
  $(id).replaceChildren(...values.map(([label,value,detail])=>{const card=make("div",undefined,"stat"),number=make("span",value,"stat-value");if(value.length>20)number.style.fontSize="17px";card.append(make("span",label,"stat-label"),number);if(detail)card.append(make("span",detail,"stat-detail"));return card;}));
}
const signatures=new WeakMap<Element,string>();
export function updateChart(id:string,signature:string,build:()=>Node[]){
  signature=zone()+"|"+weekStart+"|"+signature;
  const root=$(id);
  if(signatures.get(root)===signature)return;
  const focused=root.contains(document.activeElement)?(document.activeElement as HTMLElement)?.dataset.focusKey:undefined;
  root.replaceChildren(...build());signatures.set(root,signature);
  if(focused)([...root.querySelectorAll("[data-focus-key]")] as HTMLElement[]).find(node=>node.dataset.focusKey===focused)?.focus();
}
