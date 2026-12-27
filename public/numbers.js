/* Számok modul: az összes gyakorolható szám. Ugyanezt a listát használja az oldal (index.html, #szamok), a hangok
   előállítója (scripts/gen-numbers-audio.js) és a teszt (scripts/numbers-test.js).
   Elem: {key: fájlnév és haladás-azonosító, digits: számjeggyel, fr: betűvel (ezt olvassuk fel), group}
   Ha itt változik valami, utána: make numbers-audio. */
const NUM_GROUPS=[['a','0–20'],['b','21–69'],['c','70–99'],['d','100, 1000…'],['e','Vegyes, évszámok'],['f','Sorszámok']];
/* 1000 alatt a hagyományos helyesírás szerint: kötőjel csak 100 alatt, és csak ott, ahol nincs „et”.
   A „cent” és a „quatre-vingt” s-e csak a szám végén marad meg, „mille” előtt sem (final=false). */
const numFr=(()=>{
  const U=['zéro','un','deux','trois','quatre','cinq','six','sept','huit','neuf','dix','onze','douze','treize','quatorze','quinze','seize','dix-sept','dix-huit','dix-neuf'];
  const T={2:'vingt',3:'trente',4:'quarante',5:'cinquante',6:'soixante'};
  const under100=(n,final)=>{
    if(n<20)return U[n];
    if(n>=80)return n===80?'quatre-vingt'+(final?'s':''):'quatre-vingt-'+U[n-80];
    const t=n>=70?6:Math.floor(n/10),r=n-t*10,w=T[t];
    return !r?w:r===1||r===11?w+' et '+U[r]:w+'-'+U[r]};
  const under1000=(n,final)=>{const h=Math.floor(n/100),r=n%100;if(!h)return under100(n,final);
    return(h>1?U[h]+' ':'')+'cent'+(h>1&&!r&&final?'s':'')+(r?' '+under100(r,final):'')};
  return n=>{
    if(n===1e6)return'un million';if(n===1e9)return'un milliard';
    if(!Number.isInteger(n)||n<0||n>999999)throw new RangeError('numFr: '+n);
    const k=Math.floor(n/1000),r=n%1000;if(!k)return under1000(n,true);
    return(k>1?under1000(k,false)+' ':'')+'mille'+(r?' '+under1000(r,true):'')}})();
const NUMBERS=(()=>{
  const out=[],range=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i);
  const isYear=n=>n>=1500&&n<2100&&n!==2000; // az évszámot nem tagoljuk
  const add=(group,ns)=>{for(const n of ns)out.push({key:String(n),digits:n>=1000&&!isYear(n)?String(n).replace(/\B(?=(\d{3})+$)/g,'\u00a0'):String(n),fr:numFr(n),group})};
  add('a',range(0,20));add('b',range(21,69));add('c',range(70,99));
  add('d',[...range(1,10).map(h=>h*100),2000,10000,100000,1e6,1e9]);
  add('e',[101,110,125,171,199,202,250,281,342,365,478,595,666,777,999,1515,1789,1848,1945,1984,1999,2024,2026]);
  const ord=['premier','deuxième','troisième','quatrième','cinquième','sixième','septième','huitième','neuvième','dixième','onzième','douzième','treizième','quatorzième','quinzième','seizième','dix-septième','dix-huitième','dix-neuvième','vingtième'];
  ord.forEach((fr,i)=>{out.push({key:i?i+1+'e':'1er',digits:i?i+1+'e':'1er',fr,group:'f'});if(!i)out.push({key:'1re',digits:'1re',fr:'première',group:'f'})});
  return out})();
// A hangválasztáskor elhangzó mondat is előre elkészül, hogy a frissen választott hang is azonnal megszólaljon.
const VOICE_HELLO={key:'bonjour',fr:'Bonjour ! Je parle français.'};
if(typeof module!=='undefined')module.exports={NUM_GROUPS,NUMBERS,VOICE_HELLO,numFr};
