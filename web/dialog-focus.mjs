/** One topmost modal, with inert backgrounds and a shared script keyboard. */
let previous=null,activeDialog=null;
const inerted=new Map();
const findDialog=()=>[...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')]
 .filter(el=>el.getClientRects().length&&!el.hidden).at(-1)||null;
const keyboard=()=>document.querySelector('#renpet-keyboard:not([hidden])');
const targets=dialog=>[...dialog.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')].filter(el=>
 !el.disabled&&!el.closest('[hidden],[inert]')&&el.getAttribute('tabindex')!=='-1'&&el.getClientRects().length>0);
function restoreInert(){for(const [el,value] of inerted)el.inert=value;inerted.clear();}
export function syncModalFocus(){
 if(typeof document==='undefined')return;
 restoreInert();
 const dialog=findDialog();
 if(dialog){
  if(!activeDialog)previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  activeDialog=dialog;
  // Inert siblings at every ancestor, never the modal's own overlay or keyboard.
  for(let current=dialog;current&&current!==document.body;current=current.parentElement)
   for(const sibling of current.parentElement?.children||[])
    if(sibling!==current&&!sibling.matches('#renpet-keyboard,.app-feedback,.save-confirmation,.ux-panel-backdrop,.crowded-backdrop')){
     inerted.set(sibling,sibling.inert);sibling.inert=true;
    }
  if(!dialog.contains(document.activeElement)&&!keyboard()?.contains(document.activeElement))
   (dialog.querySelector('[data-panel-heading]')||targets(dialog)[0]||dialog)?.focus({preventScroll:true});
 }else if(activeDialog){
  activeDialog=null;
  const back=previous?.isConnected?previous:document.querySelector('[data-new],.ux-nav-item');
  previous=null;back?.focus?.({preventScroll:true});
 }
}
if(typeof document!=='undefined'){
 document.addEventListener('keydown',event=>{
  if(event.key!=='Tab')return;
  const dialog=findDialog();if(!dialog)return;
  const notice=document.querySelector('.app-feedback');
  const nodes=[...targets(dialog),...(keyboard()?targets(keyboard()):[]),...(notice?targets(notice):[])];
  if(!nodes.length){event.preventDefault();return;}
  const at=nodes.indexOf(document.activeElement);
  if(event.shiftKey&&at<=0){event.preventDefault();nodes.at(-1).focus();}
  else if(!event.shiftKey&&(at<0||at===nodes.length-1)){event.preventDefault();nodes[0].focus();}
 },true);
 document.addEventListener('focusin',event=>{
  const dialog=findDialog();if(dialog&&!dialog.contains(event.target)&&!keyboard()?.contains(event.target)&&!event.target.closest('.app-feedback'))
   targets(dialog)[0]?.focus({preventScroll:true});
 },true);
}
