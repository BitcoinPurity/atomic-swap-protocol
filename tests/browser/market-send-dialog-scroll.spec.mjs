import {expect,test} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

for(const kind of ['TAKE','ACCEPT'])test(`private ${kind} approval keeps the focused buttons inside a short viewport`,async({page,browserName})=>{
 const title=`Send ${kind} privately`;
 const tab=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
 await page.setViewportSize({width:375,height:1600});
 await loadTradingPage(page);
 await page.evaluate(async kind=>{
  const approve=kind==='TAKE'
   ? (await import('/dist/take-send-dialog.js')).approveTakeSend
   : (await import('/dist/accept-send-dialog.js')).approveAcceptSend;
  const trigger=document.createElement('button');
  trigger.textContent='Open test approval';
  trigger.onclick=()=>{
   const expiry=String(Math.floor(Date.now()/1000)+60);
   const contact={recipient_mailbox:'f3'.repeat(32)};
   void approve({operation:`SEND_${kind}`,funds_authorized:false,expires_at_utc:expiry,
    take_json:JSON.stringify({event_id:'a1'.repeat(32),expires_at:expiry,author_pubkey:'e2'.repeat(32),payload:{contact}}),
    order_json:JSON.stringify({author_pubkey:'e2'.repeat(32),payload:{contact}}),
    accept_json:JSON.stringify({event_id:'c4'.repeat(32),expires_at:expiry,
     payload:{agreement_id:'b5'.repeat(32),reservation_deadline:expiry}}),
    relay_urls:['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']},new AbortController().signal);
  };
  document.body.prepend(trigger);
 },kind);
 const trigger=page.getByRole('button',{name:'Open test approval',exact:true});
 const dialog=page.getByRole('dialog',{name:title,exact:true});
 const heading=dialog.getByRole('heading',{name:title,exact:true});
 const refusal=dialog.getByRole('button',{name:'Decline',exact:true});
 const approval=dialog.getByRole('button',{name:kind==='TAKE'?'Permission to send confidentially':'Permission to send ACCEPT',exact:true});
 await trigger.press('Enter');
 await expect(heading).toBeFocused();
 const buttonBottom=await refusal.evaluate(button=>
  button.getBoundingClientRect().bottom-button.closest('dialog').getBoundingClientRect().top);
 await page.keyboard.press('Escape');
 await expect(dialog).toHaveCount(0);

 // The modal's 16px top margin leaves the refusal partly below the viewport.
 for(const offset of [10,12,14]){
  await page.setViewportSize({width:375,height:Math.floor(buttonBottom+offset)});
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(heading).toBeFocused();
  for(const button of [refusal,approval]){
   await page.keyboard.press(tab);
   await expect(button).toBeFocused();
   await expect(button).toBeInViewport({ratio:1});
   const outlineFits=await button.evaluate(element=>{
    const dialog=element.closest('dialog');
    const buttonBox=element.getBoundingClientRect();
    const dialogBox=dialog.getBoundingClientRect();
    const style=getComputedStyle(element);
    const outline=parseFloat(style.outlineWidth)+parseFloat(style.outlineOffset);
    const left=dialogBox.left+dialog.clientLeft;
    const top=dialogBox.top+dialog.clientTop;
    return element.matches(':focus-visible')&&outline>0&&
     buttonBox.left-outline>=left&&buttonBox.right+outline<=left+dialog.clientWidth&&
     buttonBox.top-outline>=top&&buttonBox.bottom+outline<=top+dialog.clientHeight;
   });
   expect(outlineFits).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
 }
});
