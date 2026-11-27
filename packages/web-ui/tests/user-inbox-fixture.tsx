import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { zerlegeZitatBlock } from '../src/components/zitat-logik';
import { ZitatKarten } from '../src/components/ZitatAnhaenge';
import { MeineInbox } from '../src/components/MeineInbox';
import '../src/control-plane.css';
import '../src/workspace-mock.css';
import '../src/ui-scale.css';
function App() {
  const [project,setProject]=useState('Alfa');
  // P22-T203 Test-Beleg: ausschliesslich der nach Browser-Senden aus PG gelesene
  // Empfaengertext, mit unveraendertem Produkt-Parser und Produkt-Zitatkarten.
  const [empfang,setEmpfang]=useState<{text:string;project:string}|null>(null);
  useEffect(()=>{
    const lesen=(e:Event)=>setEmpfang((e as CustomEvent).detail);
    window.addEventListener('t203-pg-empfang',lesen);
    return ()=>window.removeEventListener('t203-pg-empfang',lesen);
  },[]);
  const teile=empfang?zerlegeZitatBlock(empfang.text):null;
  return <div className="synapse-control" data-theme="dark" style={{'--accent':'#66d9c0'} as React.CSSProperties}>
    <aside className="control-sidebar"><div className="brand"><span>S</span><div><strong>Synapse</strong><small>Inbox-Abnahme P22-T192</small></div></div>
      <nav><p>Aktives Projekt: {project}</p><button id="projektwechsel" onClick={()=>setProject(project==='Alfa'?'Beta':'Alfa')}>Projekt wechseln</button></nav>
      <footer><MeineInbox /></footer></aside>
    <main className="control-main"><h1>Projekt {project}</h1><p>Meine Inbox sammelt Nachrichten aus allen Projekten.</p>
      {empfang&&teile&&<article id="t203-pg-empfang"><h2>Beim Agenten empfangen (PG-Beleg)</h2>
        <p>{teile.text}</p><ZitatKarten zitate={teile.zitate} project={empfang.project}/></article>}</main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
