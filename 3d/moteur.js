'use strict';
{
const V3='cce22f92ed';
const RAD=Math.PI/180;
function repere(lat0, lon0) {
  const a = 6378137, e = 0.0066943800229, ep = e / (1 - e);
  const arc = (p) => a * ((1 - e / 4 - (3 * e * e) / 64 - (5 * e ** 3) / 256) * p - ((3 * e) / 8 + (3 * e * e) / 32 + (45 * e ** 3) / 1024) * Math.sin(2 * p) + ((15 * e * e) / 256 + (45 * e ** 3) / 1024) * Math.sin(4 * p) - ((35 * e ** 3) / 3072) * Math.sin(6 * p));
  const M0 = arc(lat0 * RAD);
  const vers = (lon, lat) => { const p = lat * RAD, s = Math.sin(p), c = Math.cos(p), t = (s / c) ** 2, n = a / Math.sqrt(1 - e * s * s), C = ep * c * c, A = (lon - lon0) * RAD * c;
    return [n * (A + ((1 - t + C) * A ** 3) / 6 + ((5 - 18 * t + t * t + 72 * C - 58 * ep) * A ** 5) / 120), arc(p) - M0 + n * (s / c) * ((A * A) / 2 + ((5 - t + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * t + t * t + 600 * C - 330 * ep) * A ** 6) / 720)]; };
  const inverse = (x, y) => { let lat = lat0 + y / 111132, lon = lon0 + x / (111320 * Math.cos(lat0 * RAD)); for (let i = 0; i < 5; i++) { const [u, v] = vers(lon, lat); lat += (y - v) / 111132; lon += (x - u) / (111320 * Math.cos(lat * RAD)); } return [lon, lat]; };
  return { vers, inverse };
}
const $=i=>document.getElementById(i), PETIT=matchMedia('(pointer:coarse)').matches, CALME=matchMedia('(prefers-reduced-motion:reduce)').matches;
let NX=1, NY=1, TOP=2.6, NC=4, MC=4, PQ=null, midiV=0; const DEG=Math.PI/180, clamp=(v,a,b)=>Math.min(b,Math.max(a,v)), srgb=h=>new THREE.Color(h).convertSRGBToLinear();
let R,H,W2,D2,ex=2,sale=true,noms=[],tuiles=[],choix='tout',rendu,scene,cam,ctl,terre;

// ---------- chargement : la carte vient de la mémoire du téléphone, le matériel commun (arbres, textures) du site ou de sa copie hors ligne
const prog=v=>{ const b=$('barre'); if(b) b.style.width=clamp(v*100,4,100)+'%'; };
const ouvrirCarte=id=>new Promise((ok,non)=>{ const o=indexedDB.open('geopdf-terrain'); o.onerror=()=>non(o.error); o.onsuccess=()=>{ const d=o.result; let q; try{ q=d.transaction('files').objectStore('files').get(id); }catch(e){ d.close(); return non(e); } q.onsuccess=()=>{ d.close(); q.result&&q.result.c3?ok(q.result.c3):non(Error('absente')); }; q.onerror=()=>{ d.close(); non(q.error); }; }; });
async function image(f){ const b=PQ.fic[f]||await (async()=>{ const r=await fetch(f+'?v='+V3); if(!r.ok) throw Error(f+' '+r.status); return r.blob(); })(), u=URL.createObjectURL(b), i=new Image(); i.src=u; await i.decode(); URL.revokeObjectURL(u); return i; }

// ---------- repères : 1 unité = 100 m, x vers l'est, z vers le sud
let CP=null; const dansCP=(x,y)=>CP&&x>CP.b[0]&&x<CP.b[2]&&y>CP.b[1]&&y<CP.b[3];
const haut=(x,y)=>{ if(dansCP(x,y)){ const i=(x-CP.b[0])/2,j=(y-CP.b[1])/2,a=Math.min(i|0,CP.nx-2),b=Math.min(j|0,CP.ny-2),u=i-a,v=j-b,k=b*CP.nx+a,h=CP.h; return CP.z+tri(h[k],h[k+1],h[k+CP.nx],h[k+CP.nx+1],u,v)/100; }
  // altitude (m) au point x,y en mètres depuis le coin nord-ouest
  const i=clamp(x/R.gw*(R.nx-1),0,R.nx-1.001), j=clamp(y/R.gh*(R.ny-1),0,R.ny-1.001), a=i|0,b=j|0,u=i-a,v=j-b,k=b*R.nx+a;
  if(FIN){ const c=FIN[k]; if(c>=0){ const s=u*4,t=v*4,m=Math.min(3,s|0),n=Math.min(3,t|0),o=c*25+n*5+m; return tri(HF[o],HF[o+1],HF[o+5],HF[o+6],s-m,t-n); } }
  return tri(H[k],H[k+1],H[k+R.nx],H[k+R.nx+1],u,v); };
// ---------- plateforme des routes : autour de chaque chemin, la grille passe de 18 m à 4,5 m et suit le profil de la route
const blocs=[]; let FIN=null, HF=null; const BE=4.4;
const profil=v=>{ const d=v[2],z=v[3],q=[]; let x=0,y=0,h=0; for(let i=0;i<d.length;i+=2){ x+=d[i]/10; y+=d[i+1]/10; h+=z?z[i>>1]/100:0; q.push([x,y,h]); } return q; };
function affiner(L){
  const nx=R.nx,ny=R.ny,sx=R.gw/(nx-1),sy=R.gh/(ny-1),fx=sx/4,fy=sy/4, V=L.filter(v=>v[0]<=5&&v[3]).sort((a,b)=>b[0]-a[0]).map(v=>({w:v[1],T:v[0]<2?9:6.5,q:profil(v)})), F=new Int32Array(nx*ny).fill(-1), C=[];
  const pas=(o,f)=>{ const {q}=o; for(let i=1;i<q.length;i++){ const [a,b,c]=q[i-1],[d,e,g]=q[i],n=Math.max(1,Math.ceil(Math.hypot(d-a,e-b)/2.5)); for(let j=i>1?1:0;j<=n;j++){ const t=j/n; f(a+(d-a)*t,b+(e-b)*t,c+(g-c)*t); } } };
  for(const o of V){ const r=o.w+BE+o.T+.5; pas(o,(x,y)=>{ const a0=Math.max(0,Math.floor((x-r)/sx)),a1=Math.min(nx-2,Math.floor((x+r)/sx)),b0=Math.max(0,Math.floor((y-r)/sy)),b1=Math.min(ny-2,Math.floor((y+r)/sy)); for(let b=b0;b<=b1;b++) for(let a=a0;a<=a1;a++){ const k=b*nx+a; if(F[k]<0){ F[k]=C.length; C.push(k); } } }); }
  const N=C.length*25, h=new Float32Array(N), D=new Float32Array(N).fill(1e9), Zp=new Float32Array(N), eau=new Uint8Array(N);
  C.forEach((k,c)=>{ const a=k%nx,b=(k/nx)|0; for(let n=0;n<5;n++) for(let m=0;m<5;m++){ const o=c*25+n*5+m; h[o]=tri(H[k],H[k+1],H[k+nx],H[k+nx+1],m/4,n/4); eau[o]=CL[Math.min(CH-1,(b+n/4)*sy/R.gh*CH|0)*CW+Math.min(CW-1,(a+m/4)*sx/R.gw*CW|0)]>4?1:0; } });
  for(const o of V){ const r=o.w+BE+o.T, T=[]; pas(o,(x,y,z)=>{ const i0=Math.max(0,Math.ceil((x-r)/fx)),i1=Math.min((nx-1)*4,Math.floor((x+r)/fx)),j0=Math.max(0,Math.ceil((y-r)/fy)),j1=Math.min((ny-1)*4,Math.floor((y+r)/fy)); for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const d=Math.hypot(i*fx-x,j*fy-y); if(d>r) continue; const a=i>>2,b=j>>2,m=i&3,n=j&3; for(let q=0;q<(n?1:2);q++) for(let p=0;p<(m?1:2);p++){ const aa=a-p,bb=b-q; if(aa<0||bb<0||aa>nx-2||bb>ny-2) continue; const c=F[bb*nx+aa]; if(c<0) continue; const t=c*25+(q?4:n)*5+(p?4:m); if(d<D[t]){ if(D[t]>1e8) T.push(t); D[t]=d; Zp[t]=z; } } } });
    for(const t of T){ let a=clamp(1-(D[t]-o.w-BE)/o.T,0,1); a=a*a*(3-2*a); if(!eau[t]) h[t]+=(Zp[t]-.16-h[t])*a; D[t]=1e9; } }
  HF=h; FIN=F; }
function tri(a,b,c,d,u,v){ return u+v<=1?a+u*(b-a)+v*(c-a):d+(1-u)*(c-d)+(1-v)*(b-d); }
const X=x=>x/100-W2, Z=y=>y/100-D2, Y=h=>(h-R.z0)/100*ex, solY=(x,z)=>Y(haut((x+W2)*100,(z+D2)*100));

// ---------- lumière commune à tous les matériaux
const v3=(a=0,b=0,c=0)=>new THREE.Vector3(a,b,c), U={uSun:{value:v3(0,1,0)},uSunC:{value:v3()},uAmb:{value:v3()},uZen:{value:v3()},uHor:{value:v3()},uNad:{value:v3()},uFd:{value:400},uEx:{value:ex},uAut:{value:0},uHiv:{value:0},uNuit:{value:0},uDim:{value:new THREE.Vector2()},uFor:{value:1},uCb:{value:0},uT:{value:0},uTan:{value:1},uDisq:{value:v3(0,1,0)},tO:{value:null},tP:{value:null},tF:{value:null},uPx:{value:800},uPres:{value:1},uBox:{value:new THREE.Vector4()},tC:{value:null},tD:{value:null},tV:{value:null},tH:{value:null},uFen:{value:v3()},uCel:{value:new THREE.Vector2(1,1)},uS0:{value:.09},uK:{value:.002},tM:{value:null},uMoi:{value:new THREE.Vector4()}};
const GL=`
uniform vec3 uSun,uSunC,uAmb,uZen,uHor,uNad,uDisq;uniform float uFd,uEx,uAut,uHiv,uNuit,uFor,uT,uTan;uniform vec2 uDim;
vec3 ciel(vec3 d){float y=max(d.y,0.);vec3 c=mix(uHor,uZen,pow(y,.55));float g=max(dot(d,uDisq),0.);return c+uSunC*(pow(g,350.)*2.+pow(g,14.)*.10)*(1.-uNuit);}
vec3 brume(vec3 c,vec3 w){float e=length(w-cameraPosition)/uFd;return mix(c,uHor,(1.-exp(-pow(e,1.6)))*.72);}
vec3 sortie(vec3 c){c=c/(1.+max(c-.55,0.)*.75);return pow(clamp(c,0.,1.),vec3(1./2.2));}
float h21(vec2 p){p=fract(p*vec2(123.34,345.45));p+=dot(p,p+34.345);return fract(p.x*p.y);}
float bruit(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
`;
const mat=(o,extra={})=>new THREE.ShaderMaterial({...o,uniforms:{...U,...extra},vertexShader:GL+o.vertexShader,fragmentShader:GL+o.fragmentShader});

// ---------- sol
const solMat=(tex,tu,def)=>mat({defines:def,extensions:{derivatives:true},
      vertexShader:`varying vec2 vU,vG;varying vec3 vW;varying float vH;void main(){vU=uv;vH=position.y;vG=(position.xz+uDim)/(2.*uDim);vec4 p=modelMatrix*vec4(position,1.);vW=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`,
      fragmentShader:`uniform sampler2D tA,tO,tP,tF;uniform vec4 uTu,uBox;uniform sampler2D tS,tC,tD,tM;uniform vec3 uFen;uniform vec2 uCel;uniform float uCb;varying vec2 vU,vG;varying vec3 vW;varying float vH;
      float can(vec2 q){float v=texture2D(tF,vec2(q.x,1.-q.y)).r*.2833;
#ifdef CAMP
      vec2 b=min(vU,1.-vU);v*=1.-smoothstep(0.,.07,min(b.x,b.y));
#endif
      return v;}
      void main(){
#ifdef TROU
      if(vW.x>uBox.x&&vW.x<uBox.z&&vW.z>uBox.y&&vW.z<uBox.w)discard;
#endif
      vec3 a=pow(texture2D(tA,vU*uTu.zw+uTu.xy).rgb,vec3(2.2));
#ifndef CAMP
      if(uFen.z>.5){vec2 mz=vW.xz*100.;float pz=smoothstep(9.,1.2,length(vW-cameraPosition));vec3 z1=texture2D(tD,mz/3.1).rgb-.5,z2=texture2D(tD,mz.yx/11.7).rgb-.5;vec2 cm=(vW.xz+(vec2(z1.r+z2.g,z1.b+z2.r)*1.15+vec2(z2.b,z2.r)*1.3)*.012*pz+uDim)/uCel,eb=min(cm-uFen.xy,uFen.xy+uFen.z-cm);float eb1=min(eb.x,eb.y);if(eb1>0.){vec4 f=texture2D(tC,cm/uFen.z);a=mix(a,pow(f.rgb/max(f.a,.01),vec3(2.2)),smoothstep(.5,1.,f.a)*smoothstep(0.,.22,eb1));}}
#endif
      vec3 pt=texture2D(tP,vec2(vG.x,1.-vG.y)).rgb;vec2 g=(pt.rg*2.-1.)*1.2*mix(1.,uEx,.75);vec3 N=normalize(vec3(-g.x,1.,-g.y));
      float o=texture2D(tO,vG).r,c=can(vG),sous=smoothstep(.015,.05,c)*uFor;
      float om=0.;vec2 dr=uSun.xz/max(length(uSun.xz),.001);for(int i=0;i<4;i++){float e=.05+.075*float(i);om=max(om,smoothstep(0.,.05,can(vG+dr*e/(2.*uDim))*1.6-e*uTan));}
      o*=1.-.8*om*uFor*(1.-sous);
#ifdef CAMP
      o*=1.-.88*texture2D(tS,vU).r;a*=mix(1.,.74,texture2D(tS,vU).g);
#endif
      float vert=smoothstep(.0,.05,a.g-max(a.r,a.b)*.93);
      vec2 mw=texture2D(tM,vec2(vG.x,1.-vG.y)).rg;float hu=clamp(mw.r*1.1,0.,1.)*(1.-sous*.7);mw.g=smoothstep(.10,.55,mw.g);if(hu>.02){vec2 mh=vW.xz*100.;float lo=smoothstep(1.,7.,length(vW-cameraPosition)),t1=bruit(mh/34.)*.6+bruit(mh/11.)*.4,t2=bruit(mh/3.1)*.65+bruit(mh/1.3)*.35;
        vec3 he=mix(mix(vec3(.088,.128,.036),vec3(.215,.190,.078),smoothstep(.34,.66,t1)),mix(vec3(.205,.155,.064),vec3(.290,.210,.094),smoothstep(.34,.66,t1)),uAut);he*=mix(.66,1.08,lo)*(.62+.76*t2);
        vec3 bu=mix(vec3(.046,.074,.026),vec3(.092,.062,.030),uAut)*(.8+.5*t1);he=mix(he,bu,smoothstep(.60-.38*mw.g,.72-.38*mw.g,bruit(mh/5.7+3.)*.7+bruit(mh/2.3)*.3)*min(1.,mw.g*2.2)*.80*lo);a=mix(a,mix(he,a*.8,.28),hu*.82);}
      a=mix(a,a*vec3(1.24,.95,.70),(1.-hu)*uAut*(1.-sous)*smoothstep(.02,.09,a.g)*vert);
      float nb=bruit(vW.xz*2.1)*.6+bruit(vW.xz*9.)*.4;float ng=uHiv*(1.-hu*.13*smoothstep(.35,.7,bruit(vW.xz*31.)))*mix(.93,.80,sous)*(1.-.25*smoothstep(.55,1.1,length(g)))*(.93+.07*nb);a=mix(a,vec3(.80,.86,.95),ng);
      a*=mix(1.,.62,sous*(1.-.45*uHiv));vec2 mq=vW.xz*100.;vec3 e1=texture2D(tD,mq/4.3).rgb,e2=texture2D(tD,vec2(mq.x*.83+mq.y*.56,mq.y*.83-mq.x*.56)/17.).rgb;float vg=max(smoothstep(-.012,.02,a.g-a.r*.97),hu);vec3 pw=vec3((1.-sous)*vg,(1.-sous)*(1.-vg),sous);
      float dt=dot(e1,pw)+dot(e2,pw)*.8-.9,rl=dot(e1-texture2D(tD,mq/4.3+uSun.xz*.007).rgb,pw);float zo=smoothstep(7.,1.,length(vW-cameraPosition));a*=max(.10,1.+(dt*(1.3+.75*zo)+rl*(1.5+1.1*zo))*(1.-uHiv*.86));a=mix(a,a*mix(vec3(.80,.92,.78),vec3(1.18,1.06,.96),e1.r),vg*zo*(1.-sous)*(1.-uHiv));
      vec3 l=uAmb*pt.b*(.55+.45*N.y)+uSunC*max(dot(N,uSun),0.)*o;vec3 k=a*l;
      if(uCb>0.){float m=vH*10.,f=abs(fract(m-.5)-.5)/fwidth(m),j=abs(fract(m/5.-.5)-.5)/fwidth(m/5.);k=mix(k,vec3(1.,.93,.75)*(.25+l*.5),uCb*max((1.-smoothstep(.4,1.2,f))*.5,(1.-smoothstep(.8,1.8,j))*.85));}
      gl_FragColor=vec4(sortie(brume(k,vW)),1.);}`},{tA:{value:tex},uTu:{value:tu},tS:{value:null},uBox:U.uBox,uCb:U.uCb});
let ombreT=null;
const ombresCamp=()=>{};
let camps=[],mToits=[],vitre,lampe;
const caler=()=>{ const v=1+(ex-1)*.42; if(CP) for(const G of camps){ const {x,y,sol}=G.userData; G.position.set(X(x),(sol-R.z0)/100*ex,Z(y)); G.scale.set(.0105,.0105*v,.0105); } if(lampe) lampe.position.y=(446.0-R.z0)/100*ex+.02*v; };
function terrain(tex){
  const pi=(R.nx-1)/NX, pj=(R.ny-1)/NY, dx=R.gw/(R.nx-1), dy=R.gh/(R.ny-1);
  for(let q=0;q<NY;q++) for(let p=0;p<NX;p++){
    const nb=3, BL=[...Array(nb*nb)].map(()=>[]); let nf=0; for(let j=0;j<pj;j++) for(let i=0;i<pi;i++) if(FIN[(q*pj+j)*R.nx+p*pi+i]>=0){ nf++; BL[Math.min(nb-1,j*nb/pj|0)*nb+Math.min(nb-1,i*nb/pi|0)].push(j*pi+i); } const n=(pi+1)*(pj+1), P=new Float32Array(n*3), V=new Float32Array(n*2), I=new Uint32Array((pi*pj-nf)*6); let a=0,t=0;
    for(let j=0;j<=pj;j++) for(let i=0;i<=pi;i++,a++){ const gi=p*pi+i, gj=q*pj+j; P[a*3]=gi*dx/100-W2; P[a*3+1]=(H[gj*R.nx+gi]-R.z0)/100; P[a*3+2]=gj*dy/100-D2; V[a*2]=i/pi; V[a*2+1]=1-j/pj; }
    for(let j=0;j<pj;j++) for(let i=0;i<pi;i++){ if(FIN[(q*pj+j)*R.nx+p*pi+i]>=0) continue; const k=j*(pi+1)+i, l=k+pi+1; I.set([k,l,k+1,k+1,l,l+1],t); t+=6; }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(P,3)); g.setAttribute('uv',new THREE.BufferAttribute(V,2)); g.setIndex(new THREE.BufferAttribute(I,1));
    const base=new THREE.Vector4(p/NX,1-(q+1)/NY,1/NX,1/NY), m=new THREE.Mesh(g,solMat(tex,base.clone(),{})); terre.add(m);
    for(const B of BL){ if(!B.length) continue; const fait=(k)=>{ const s=k+1,P=new Float32Array(B.length*s*s*3),V=new Float32Array(B.length*s*s*2),I=new Uint32Array(B.length*k*k*6); let a=0,t=0; for(const e of B){ const j=(e/pi)|0,i=e%pi,c=FIN[(q*pj+j)*R.nx+p*pi+i],o=a,f=4/k; for(let n=0;n<s;n++) for(let m=0;m<s;m++,a++){ P[a*3]=(p*pi+i+m/k)*dx/100-W2; P[a*3+1]=(HF[c*25+n*f*5+m*f]-R.z0)/100; P[a*3+2]=(q*pj+j+n/k)*dy/100-D2; V[a*2]=(i+m/k)/pi; V[a*2+1]=1-(j+n/k)/pj; } for(let n=0;n<k;n++) for(let m=0;m<k;m++){ const x=o+n*s+m,y=x+s; I.set([x,y,x+1,x+1,y,y+1],t); t+=6; } } const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(P,3)); g.setAttribute('uv',new THREE.BufferAttribute(V,2)); g.setIndex(new THREE.BufferAttribute(I,1)); const z=new THREE.Mesh(g,m.material); terre.add(z); return z; }; const f=fait(4), g=fait(1); f.geometry.computeBoundingSphere(); const s=f.geometry.boundingSphere; blocs.push({f,g,x:s.center.x,z:s.center.z,r:s.radius}); }
    tuiles.push({m,base,f:`t${p}${q}.jpg`,x0:p/NX*W2*2-W2,x1:(p+1)/NX*W2*2-W2,z0:q/NY*D2*2-D2,z1:(q+1)/NY*D2*2-D2,etat:0});
  }
  const P=[],C=[],I=[], cote=(n,f)=>{ const o=P.length/3; for(let i=0;i<n;i++){ const [gi,gj]=f(i), h=(H[gj*R.nx+gi]-R.z0)/100, x=gi*dx/100-W2, z=gj*dy/100-D2;
      [h,Math.max(0,h-.05),0].forEach((y,k)=>{ P.push(x,y,z); const c=srgb(['#4c5a35','#94694a','#4b3222'][k]); C.push(c.r,c.g,c.b); }); if(i) for(let k=0;k<2;k++){ const a=o+(i-1)*3+k, b=o+i*3+k; I.push(a,a+1,b,b,a+1,b+1); } } };
  cote(R.nx,i=>[i,R.ny-1]); cote(R.ny,i=>[R.nx-1,R.ny-1-i]); cote(R.nx,i=>[R.nx-1-i,0]); cote(R.ny,i=>[0,i]);
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('color',new THREE.Float32BufferAttribute(C,3)); g.setIndex(I); g.computeVertexNormals();
  terre.add(new THREE.Mesh(g,new THREE.MeshLambertMaterial({vertexColors:true,side:THREE.DoubleSide})));
}

// ---------- ombres du relief : on remonte vers le soleil sur une grille de 36 m
let ON=401, OM=238, hO,dO;
function ombres(){
  const s=U.uSun.value, hz=Math.hypot(s.x,s.z)||1e-3, tan=s.y/hz, ux=s.x/hz, uz=s.z/hz, cx=2*W2/(ON-1), cz=2*D2/(OM-1), top=TOP*ex+.3; U.uTan.value=Math.max(tan,.02);
  for(let j=0,k=0;j<OM;j++) for(let i=0;i<ON;i++,k++){ const h=hO[k]*ex+.04; let m=1; for(let d=.55,p=.36;;d+=p,p*=1.05){ const y=h+d*tan; if(y>top) break; const a=(i+ux*d/cx+.5)|0,b=(j+uz*d/cz+.5)|0; if(a<0||b<0||a>=ON||b>=OM) break; const c=(y-hO[b*ON+a]*ex)/(d*.03+.03); if(c<m){ m=c; if(m<=0) break; } } dO[k]=clamp(m,0,1)*255; }
  U.tO.value.needsUpdate=true;
}

// ---------- eau
function eau(L){
  const P=[],I=[]; for(const l of L){ let n_=0; const v=r=>{ const o=[]; for(let i=0;i<r.length;i+=2){ const p=new THREE.Vector2(r[i]/100-W2,r[i+1]/100-D2); p.h=l.h?l.h[n_]:l.z; n_++; o.push(p); } return o; }, [c,...t]=l.r.map(v);
    if(THREE.ShapeUtils.isClockWise(c)) c.reverse(); t.forEach(h=>{ if(!THREE.ShapeUtils.isClockWise(h)) h.reverse(); });
    const f=THREE.ShapeUtils.triangulateShape(c,t), o=P.length/3; for(const a of [c,...t].flat()) P.push(a.x,(a.h-R.z0)/100+.0018,a.y); f.forEach(a=>I.push(o+a[0],o+a[2],o+a[1])); }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setIndex(P.length>196000?new THREE.BufferAttribute(new Uint32Array(I),1):I);
  const h=new Uint16Array(hO.length); for(let i=0;i<h.length;i++) h[i]=THREE.DataUtils.toHalfFloat(hO[i]); U.tH.value=new THREE.DataTexture(h,ON,OM,THREE.RedFormat,THREE.HalfFloatType); Object.assign(U.tH.value,{magFilter:THREE.LinearFilter,minFilter:THREE.LinearFilter,needsUpdate:true});
  const m=new THREE.Mesh(g,mat({transparent:true,depthWrite:false,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-6,
    vertexShader:'varying vec3 w;void main(){vec4 p=modelMatrix*vec4(position,1.);w=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}',
    fragmentShader:`varying vec3 w;uniform sampler2D tO,tF,tH,tV;
      vec3 fo(vec2 g){return texture2D(tF,vec2(g.x,1.-g.y)).rgb;}
      void main(){vec3 d=cameraPosition-w;float e=length(d);vec3 V=d/e;vec2 q=w.xz,g=(q+uDim)/(2.*uDim),p=q*100.;float o=texture2D(tO,g).r,ri=fo(g).b*42.5;
      // risées : plaques lisses et plaques ridées, plus calme près des rives
      float ve=smoothstep(.30,.70,bruit(q*.62+uT*.02)*.6+bruit(q*2.1-uT*.035)*.4),am=mix(.045,.17,ve)*mix(.30,1.,smoothstep(1.,26.,ri))/(1.+e*.012);
      vec2 n=(texture2D(tV,p/37.+uT*vec2(.018,.011)).rg-.5)*1.1+(texture2D(tV,p.yx/12.7-uT*vec2(.027,.019)).rg-.5)*.95+(texture2D(tV,p/4.1+uT*vec2(-.045,.052)).rg-.5)*.7;
      vec3 N=normalize(vec3(-n.x*am*2.2,1.,-n.y*am*2.2)),N2=normalize(vec3(-n.x*am,1.,-n.y*am)),r=reflect(-V,N),rm=reflect(-V,N2);r.y=abs(r.y)+.003;rm.y=abs(rm.y)+.003;r=normalize(r);float c=max(dot(V,mix(N,N2,.5)),0.),F=.022+.978*pow(1.-c,5.);
      // reflet : on suit le rayon jusqu'aux arbres et aux montagnes
      float hit=0.,ha=0.,t=.05;for(int i=0;i<${PETIT?8:11};i++){t*=${PETIT?'1.95':'1.62'};vec3 P=w+rm*t;vec2 h=(P.xz+uDim)/(2.*uDim);if(h.x<0.||h.y<0.||h.x>1.||h.y>1.)break;float ar=fo(h).r*.2833*(1.+(uEx-1.)*.42),y=texture2D(tH,h).r*uEx+ar-P.y,k=clamp(y/(t*.11+.02),0.,1.);if(k>hit){hit=k;ha=clamp(y/max(ar,.02),0.,1.);}}
      float me=bruit((w.xz+rm.xz*2.)*3.1+n);vec3 fe=mix(vec3(.030,.056,.022),mix(vec3(.020,.042,.022),mix(vec3(.21,.150,.036),vec3(.165,.072,.026),smoothstep(.5,.8,me)),smoothstep(.30,.52,me)),uAut);fe*=mix(1.25,.55,ha)*(.75+.5*bruit(p*.09+n*3.));vec3 k=mix(ciel(r),fe*(uAmb*1.05+uSunC*.42*(.3+.7*o)),hit*.95);
      float pr=smoothstep(0.,13.,ri);vec3 fond=mix(vec3(.050,.058,.030),vec3(.0055,.0185,.0235),pr)*(uAmb*1.15+uSunC*(.25+.75*o)*.75);fond*=.92+.16*ve;
      float sp=max(dot(r,uSun),0.);vec3 ec=uSunC*o*(1.-hit)*(pow(sp,420.)*2.6+pow(sp,60.)*.10)*(1.-uNuit*.5);
      vec3 eau=mix(fond,k,F)+ec;float al=max(mix(.36,.97,smoothstep(0.,5.5,ri)),F);al=min(1.,al+dot(ec,vec3(.4)));
      if(uHiv>0.){vec3 v=texture2D(tV,p/90.).rgb;float n2=bruit(q*.8)*.5+bruit(q*3.3)*.25+v.b*.4;vec3 gl=mix(vec3(.60,.71,.82),vec3(.84,.89,.96),smoothstep(.28,.62,n2));gl*=1.+(v.r-.5)*.22+(texture2D(tV,p/14.).r-.5)*.10;gl*=uAmb+uSunC*max(uSun.y,0.)*o;eau=mix(eau,gl,uHiv);al=mix(al,1.,uHiv);}
      gl_FragColor=vec4(sortie(brume(eau,w)),al);}`})); m.renderOrder=2; if(I.length) terre.add(m); }

// ---------- chemins, sentiers et ruisseaux : surfaces drapées sur le relief, à leur vraie largeur, nettes à toute distance
function voies(L){
  const P=[],N=[],A=[],I=[],ordre=[20,15,7,6,9,10,11,12,13,14,5,4,2,3,1,0]; let k=0;
  for(const t0 of ordre) for(const v_ of L){ const [t,w]=v_; if(t!=t0) continue; const q=[], plat=t<=5&&v_[3]; for(const [x,y,z] of profil(v_)){ const n=q.length; if(n){ const [a,b,c]=q[n-1],l=Math.hypot(x-a,y-b); if(l<.05) continue; const m=Math.ceil(l/(plat?3:5)); for(let j=1;j<m;j++) q.push([a+(x-a)*j/m,b+(y-b)*j/m,c+(z-c)*j/m]); } q.push([x,y,z]); }
    if(q.length<2) continue; let u=0; q.forEach(([x,y,z],i)=>{ const a=q[Math.max(0,i-1)],b=q[Math.min(q.length-1,i+1)],l=Math.hypot(b[0]-a[0],b[1]-a[1])||1,nx=-(b[1]-a[1])/l,ny=(b[0]-a[0])/l; if(i) u+=Math.hypot(x-q[i-1][0],y-q[i-1][1]);
      for(const s of [-1,1]){ const ex_=x+nx*s*w,ey=y+ny*s*w; P.push(X(ex_),plat?(z-R.z0)/100+.0004:(haut(clamp(ex_,0,R.gw),clamp(ey,0,R.gh))-R.z0)/100+.0004,Z(ey)); N.push(nx,ny); A.push(s,u,w,t); } if(i) I.push(k-2,k,k-1,k-1,k,k+1); k+=2; }); }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('aN',new THREE.Float32BufferAttribute(N,2)); g.setAttribute('aV',new THREE.Float32BufferAttribute(A,4)); g.setIndex(I);
  const m=new THREE.Mesh(g,mat({transparent:true,depthWrite:false,side:THREE.DoubleSide,extensions:{derivatives:true},polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-8,
    vertexShader:`attribute vec2 aN;attribute vec4 aV;uniform float uPx;varying vec4 vV;varying vec3 vW;varying vec2 vG;varying float vM;
      void main(){float s=aV.x,w=aV.z,t=aV.w;vec3 b=vec3(position.x,position.y*uEx,position.z);float d=distance(cameraPosition,b),m=d*100./uPx,k=t<.5?1.35:t<1.5?1.15:t<4.5?1.:t<5.5?.75:t<6.5?.50:t<7.5?.40:t<10.5?.55:t<14.5?.85:t<15.5?.8:.6;
      b.xz+=aN*s*(max(w,k*m)-w)*.01;vec3 z=cameraPosition-b;float D=length(z);b+=z/D*min(D*.3,.0012+D*.010);vV=vec4(s,aV.y,w,t);vM=m;vW=b;vG=(b.xz+uDim)/(2.*uDim);gl_Position=projectionMatrix*viewMatrix*vec4(b,1.);}`,
    fragmentShader:`uniform sampler2D tO,tP,tF,tD,tV;varying vec4 vV;varying vec3 vW;varying vec2 vG;varying float vM;
      float can(vec2 q){return texture2D(tF,vec2(q.x,1.-q.y)).r*.2833;} float tr(float x,float l,float f){return smoothstep(l+f,l-f*.2,abs(x));}
      void main(){float s=vV.x,u=vV.y,w=vV.z,t=vV.w,x=s*w,ax=abs(x),bd=(1.-abs(s))*w,f=fwidth(x)+.004;vec2 q=vW.xz*100.;vec3 e1=texture2D(tD,q/2.6).rgb,e2=texture2D(tD,vec2(q.y,-q.x)/9.1).rgb;
      float nz=bruit(q*.55)*.6+bruit(q*1.9)*.4,lg=bruit(vec2(u*.05,t*7.)),tx=(e1.g-.5)*1.2+(e2.g-.5)*.9,rl=(e1.g-texture2D(tD,q/2.6+uSun.xz*.008).g)*1.6,al=1.,ne=.9;vec3 a,gr=mix(vec3(.42,.325,.205),vec3(.33,.275,.20),lg)*(.88+.26*nz);
      if(t<1.5){float ch=w-(t<.5?1.05:.75);vec3 as=vec3(.098,.099,.104)*(1.+tx*.55)*(.88+.28*nz);as*=1.+.16*exp(-pow((abs(ax-ch*.48)-.0)/.5,2.));float cr=smoothstep(.018,.0,abs(bruit(q*.42+7.)-.5))*.35;as*=1.-cr*smoothstep(.12,.03,vM);
        float ja=t<.5?tr(ax-.15,.055,f):tr(x,.06,f)*step(.55,fract(u/9.)),bl=t<.5?tr(ax-ch+.25,.055,f):0.;as=mix(as,vec3(.66,.43,.04),ja*.85);as=mix(as,vec3(.62),bl*.75);a=mix(gr*(1.+tx+rl),as,smoothstep(ch+.10,ch-.06,ax+(nz-.5)*.18));al=smoothstep(0.,.45,bd+(nz-.5)*.22+(e1.r-.5)*.15);ne=.52+.3*nz-.25*exp(-pow((ax-ch*.48)/.6,2.));}
      else if(t<5.5){float r1=exp(-pow((ax-.84)/.30,2.)),ce=exp(-pow(ax/.36,2.));a=gr*(1.+tx*1.2+rl)*(1.+.17*r1-.12*ce);a*=1.-.42*smoothstep(.70,.84,bruit(vec2(u*.13,s*1.2+t)))*r1;
        if(t>3.5){float he=ce*smoothstep(.36,.60,bruit(vec2(u*.17,3.+t))+(e1.r-.5)*.7)*(t>4.5?.9:.35);a=mix(a,vec3(.080,.125,.034)*(1.+(e1.r-.5)*2.),he*(1.-uAut*.4));}al=smoothstep(.02,.62,bd+(bruit(vec2(u*.045,s*2.+t))-.5)*.55+(e1.r-.5)*.34+(nz-.5)*.16);ne=.90-.10*r1;}
      else if(t<7.5){float r1=exp(-pow((ax-.80)/.28,2.));vec3 te=vec3(.215,.155,.092)*(1.+tx*1.2+rl),he=mix(vec3(.072,.115,.032),vec3(.15,.12,.045),uAut*.7)*(1.+(e1.r-.5)*2.);a=mix(he,te,clamp(r1*1.35*smoothstep(.22,.5,nz+.14),0.,1.));al=smoothstep(0.,.60,bd+(bruit(vec2(u*.05,s*2.+t))-.5)*.45+(e1.r-.5)*.30+(nz-.5)*.18)*(t>6.5?.5:.92);al*=1.-.55*uHiv;ne=.97;}
      else if(t<14.5){a=mix(vec3(.245,.172,.105),vec3(.165,.118,.078),nz)*(1.+tx+rl+(e1.b-.5)*.7);al=smoothstep(0.,.26,bd+(nz-.5)*.24);vec3 ni=t<9.5?vec3(.60,.52,.38):t<10.5?vec3(.30,.14,.33):t<11.5?vec3(.075,.31,.11):t<12.5?vec3(.045,.17,.43):t<13.5?vec3(.02,.022,.026):vec3(.44,.035,.05);a=mix(a,ni,smoothstep(.22,.85,vM)*.88);ne=.55*(1.-smoothstep(.3,.9,vM)*.6);}
      else if(t<15.5){a=vec3(.17,.045,.38);al=.6*step(.36,fract(u/140.))*smoothstep(2.,5.,vM);if(al<.01)discard;ne=0.;}
      else{vec2 v=texture2D(tV,vec2(u*.9-uT*2.2,x*1.6)/7.).rg-.5;vec3 V=normalize(cameraPosition-vW),N=normalize(vec3(v.x*.5,1.,v.y*.5)),r=reflect(-V,N);r.y=abs(r.y);float F=.03+.9*pow(1.-max(dot(V,N),0.),5.);a=vec3(.030,.036,.022)*(1.+(nz-.5)*.8);al=smoothstep(0.,.5,bd+(nz-.5)*.9)*.93;vec3 l=uAmb*1.1+uSunC*.35;vec3 k=mix(a*l,ciel(r)*.8,F)+vec3(.5)*smoothstep(.30,.42,v.x+v.y)*l*.25;k=mix(k,vec3(.66,.74,.82)*(uAmb+uSunC*.5),uHiv*.92);gl_FragColor=vec4(sortie(brume(k,vW)),al);return;}
      a=mix(a,vec3(.79,.835,.90)*(1.+tx*.10+rl*.25)*(.96+.07*nz),uHiv*clamp(ne,0.,1.));
      vec3 pt=texture2D(tP,vec2(vG.x,1.-vG.y)).rgb;vec2 g=(pt.rg*2.-1.)*1.2*mix(1.,uEx,.75);vec3 N=normalize(vec3(-g.x,1.,-g.y));float o=texture2D(tO,vG).r,om=0.;vec2 dr=uSun.xz/max(length(uSun.xz),.001);for(int i=0;i<4;i++){float e=.10+.075*float(i);om=max(om,smoothstep(0.,.06,can(vG+dr*e/(2.*uDim))*1.3-e*uTan));}o*=1.-.50*om*uFor;
      gl_FragColor=vec4(sortie(brume(a*(uAmb*pt.b*(.55+.45*N.y)+uSunC*max(dot(N,uSun),0.)*o),vW)),al);}`})); m.renderOrder=2.5; m.frustumCulled=false; scene.add(m); }

// ---------- forêt : hauteur mesurée au LiDAR, essences de la carte écoforestière, plantation au hasard
let arbreMat,arbreCamp; let CF,CW,CH,EF,EW,EH,EC; const bosquets=[]; let GX=24, GY=14; let budget=PETIT?90000:230000;
const NOMS_E=['sapin et épinette','épinette','pin','mélèze','bouleau','peuplier','érable','feuillus mélangés'];
let CD; const distV=(x,y)=>{ const i=clamp(x/R.gw*CW-.5,0,CW-1.001),j=clamp(y/R.gh*CH-.5,0,CH-1.001),a=i|0,b=j|0,u=i-a,v=j-b,k=b*CW+a; return ((CD[k]*(1-u)+CD[k+1]*u)*(1-v)+(CD[k+CW]*(1-u)+CD[k+CW+1]*u)*v)/6-4; };
const canopee=(x,y)=>CF[clamp(y/R.gh*CH|0,0,CH-1)*CW+clamp(x/R.gw*CW|0,0,CW-1)]/9, essence=(x,y)=>EC[EF[clamp(y/R.gh*EH|0,0,EH-1)*EW+clamp(x/R.gw*EW|0,0,EW-1)]]||EC[0];
// Chaque arbre est une image d'un modèle détaillé (branches et feuilles), vue sous quatre angles, avec ses normales pour réagir au soleil
function planche(c,a){ const w=c.width,h=c.height,k=document.createElement('canvas'); k.width=w; k.height=h; const g=k.getContext('2d',{willReadFrequently:true}); g.drawImage(c,0,0); const d=g.getImageData(0,0,w,h); g.drawImage(a,0,0); const e=g.getImageData(0,0,w,h).data, D=new Uint8Array(d.data.buffer.slice(0)); for(let i=3;i<D.length;i+=4) D[i]=e[i-3];
  const t=new THREE.DataTexture(D,w,h,THREE.RGBAFormat); t.generateMipmaps=true; t.minFilter=THREE.LinearMipmapLinearFilter; t.magFilter=THREE.LinearFilter; t.needsUpdate=true; return t; }
const pgA=new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3);
function planter(A,Q,lo,hi,x,z,ra,s0,mt){ const g1=new THREE.InstancedBufferGeometry(); g1.setAttribute('position',pgA); g1.setIndex([0,1,2,0,2,3]); g1.setAttribute('aP',new THREE.InstancedBufferAttribute(new Float32Array(A),4)); g1.setAttribute('aR',new THREE.InstancedBufferAttribute(new Float32Array(Q),2)); const o=new THREE.Mesh(g1,mt||arbreMat); o.frustumCulled=false; scene.add(o); const c=[]; for(let l=0,i=Q.length/2;l<12;l++){ while(i>0&&Q[i*2-2]>=4**-l) i--; c.push(i); } bosquets.push({o,g1,c,n:Q.length/2,x,z,lo:(lo-R.z0)/100,hi:(hi-R.z0)/100+.3,r:ra,s0}); }
function foret(ac,aa){
  const S0=PETIT?.088:.070; U.uS0.value=S0; U.tR={value:planche(ac,aa)};
  const src={side:THREE.DoubleSide,extensions:{derivatives:true,shaderTextureLOD:true},vertexShader:`attribute vec4 aP;attribute vec2 aR;uniform sampler2D tO;uniform vec4 uMoi;uniform float uS0,uK,uPx,uPres;varying vec2 vT;varying vec3 vC,vB,vS,vH,vL;varying vec4 vI;varying vec2 vF;
    vec3 c8(float i,vec3 a,vec3 b,vec3 c,vec3 d,vec3 e,vec3 f,vec3 g,vec3 h){return i<.5?a:i<1.5?b:i<2.5?c:i<3.5?d:i<4.5?e:i<5.5?f:i<6.5?g:h;}
    void main(){float ty=floor(aP.w/64.),h=aP.w-ty*64.,ced=step(7.5,ty),con=max(step(ty,3.5),ced),mel=step(2.5,ty)*step(ty,3.5);vec3 b=vec3(aP.x,aP.y*uEx-.012,aP.z);float d=distance(cameraPosition,b),lv=max(0.,log2(uK*d/uS0)-1.2*smoothstep(50.,180.,d)),ln=floor(lv),lt=smoothstep(.72,1.,lv-ln),f=exp2(-2.*ln),s=uS0*exp2(ln+lt),g=1.;
    float r1=h21(aP.xz*1.7),r2=h21(aP.zx*2.3+4.1),r3=h21(aP.xz*.9+9.7),r4=h21(aP.zx*3.1+2.3),jeune=smoothstep(9.,4.,h);
    float lar=c8(ty,vec3(.94),vec3(.72),vec3(1.20),vec3(.92),vec3(1.20),vec3(1.28),vec3(1.62),vec3(1.54)).x;
    float dia=s*lar*(.78+.60*r1)*mix(1.,.72,jeune),ht=h*.01*(1.+(uEx-1.)*.42)*(.82+.36*r2);ht=max(ht,dia*mix(.86,1.35,con));float vu=uFor*(aR.x<f*.25?1.:aR.x<f?1.-smoothstep(0.,1.,lt*1.6-r4*.6):0.)*smoothstep(-.4,.8,aR.y-min(dia*41.,33.)-.3)*smoothstep(.22,.38,d/uPres);if(uMoi.w>.5){vec3 ab=uMoi.xyz-cameraPosition,q=b+vec3(0.,ht*.5,0.);float k=clamp(dot(q-cameraPosition,ab)/dot(ab,ab),0.,1.);vu*=smoothstep(.10,.24,distance(q,cameraPosition+ab*k)-dia*.15);}
    float nu=step(r3*.96+.02,uHiv)*max(1.-con,mel);
    float col=ced>.5?8.:ty<1.5?floor(r4*2.999):ty<2.5?3.+step(.5,r4):ty<3.5?5.+nu:ty<5.5?(nu>.5?14.:10.)+step(.5,r4):(nu>.5?12.+step(.5,r4):7.+floor(r4*2.999));
    vec3 m=b+vec3(0.,ht*.5*g,0.),z=cameraPosition-m;float D=length(z);z/=D;vec3 dr=normalize(vec3(z.z,0.,-z.x)+vec3(1e-5,0.,0.)),up=cross(z,dr);float pc=(r3-.5)*.13,cp=cos(pc),sp=sin(pc);vec3 R=dr*cp+up*sp,V=up*cp-dr*sp;
    float e=asin(clamp(z.y,-1.,1.))*57.3+(r2-.5)*13.,rf=smoothstep(17.,26.,e)+smoothstep(40.,49.,e)+smoothstep(63.5,72.5,e),ra=min(floor(rf),2.),ct=sqrt(max(0.,1.-z.y*z.y)),st=abs(z.y),hy=(ht*ct+dia*st)*.53,hx=dia*.54;
    vec3 w=m+(R*position.x*hx+V*position.y*hy)*g+z*min(dia*.32,D*.3);float fl=r1<.5?-1.:1.;
    vT=vec2((col+.5+position.x*fl*.492)/16.,(ra+.5-position.y*.496)/4.);vL=vec3(clamp(log2(max(384./max(hy*2.*uPx/D,.5),192./max(hx*2.*uPx/D,.5)))-.55,0.,4.6),nu,con*(1.-mel));
    vF=vec2(vu,rf-ra);vS=vec3(dot(uSun,R)*fl,dot(uSun,V),dot(uSun,z));vH=vec3(R.y*fl,V.y,z.y);
    float o=texture2D(tO,(b.xz+uDim)/(2.*uDim)).r,q=length(w-cameraPosition)/uFd;vI=vec4(o,(1.-exp(-pow(q,1.6)))*.72,position.y*.5+.5,r2);
    if(ced>.5){dia=.052*(.95+.2*r1)*g;}vec3 c=c8(ty,vec3(.040,.086,.046),vec3(.032,.066,.040),vec3(.066,.112,.052),vec3(.105,.170,.055),vec3(.130,.205,.062),vec3(.112,.186,.056),vec3(.068,.142,.036),vec3(.082,.152,.044));
    c*=mix(vec3(.72,.74,.72),vec3(1.36,1.30,1.22),fract(r2*7.3));c=mix(c,c*vec3(1.18,1.10,.92),jeune);
    // automne : chaque arbre tire sa couleur selon son essence
    vec3 ja=vec3(.470,.330,.078),oc=vec3(.420,.232,.062),og=vec3(.370,.148,.050),ro=vec3(.285,.078,.044),vi=vec3(.185,.054,.044),ve=vec3(.165,.185,.056);
    vec3 pe=c8(ty,c,c,c,oc,r3<.62?ja:r3<.84?oc:r3<.93?og:ve,r3<.46?ja:r3<.74?oc:r3<.88?og:ve,r3<.34?ro:r3<.66?og:r3<.82?oc:r3<.91?vi:ja,r3<.26?ja:r3<.52?oc:r3<.76?og:r3<.90?ro:ve);
    pe=mix(vec3(dot(pe,vec3(.30,.56,.14))),pe,.84)*(.46+.46*r4);vC=mix(c,pe,uAut*max(1.-con,mel)*smoothstep(-.05,.12,r1));
    if(ced>.5)vC=vec3(.082,.132,.040);vB=c8(ty,vec3(.10,.078,.060),vec3(.09,.072,.058),vec3(.13,.085,.062),vec3(.115,.088,.068),mix(vec3(.52,.49,.45),vec3(.128,.102,.098),nu),mix(vec3(.25,.25,.20),vec3(.130,.122,.108),nu),vec3(.098,.088,.084),vec3(.108,.096,.089))*(.8+.4*r2);if(nu>.5&&ty>3.5&&ty<5.5)vB=mix(vB,vec3(.50,.48,.45)*(ty<4.5?1.:.55),smoothstep(-.05,-.8,position.y));
    gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);if(vu<.02)gl_Position=vec4(2.,2.,2.,1.);}`,
    fragmentShader:`uniform sampler2D tR;varying vec2 vT;varying vec3 vC,vB,vS,vH,vL;varying vec4 vI;varying vec2 vF;void main(){vec4 t=texture2DLodEXT(tR,vT,vL.x);if(vF.y>.01)t=mix(t,texture2DLodEXT(tR,vT+vec2(0.,.25),vL.x),vF.y);float a=t.a*(1.+.20*vL.x*(1.-vL.y));
    #ifdef LISSE
      a=vL.y>.5?clamp(a*1.12+(h21(floor(gl_FragCoord.xy))-.5)*.30*step(.02,a),0.,1.):clamp((a-.42)/max(fwidth(a),.30)+.5,0.,1.);if(vF.x<.99)a*=clamp(vF.x+(h21(floor(gl_FragCoord.xy)+3.)-.5)*.22,0.,1.);if(a<.06)discard;
    #else
      if(a<mix(.42,.12+.5*h21(floor(gl_FragCoord.xy)),vL.y)||vF.x<h21(floor(gl_FragCoord.xy)+3.))discard;
    #endif
    vec3 n=vec3(t.gb*2.-1.,0.);n.z=sqrt(max(0.,1.-dot(n.xy,n.xy)));float bo=max(vL.y,1.-smoothstep(.25,.31,t.r)),sh=mix(clamp((t.r-.28)/.72,0.,1.)*1.25,mix(t.r*3.6,t.r,vL.y),bo),h=dot(n,vH),l=dot(n,vS);
    vec3 c=mix(vC*mix(vec3(.90,.96,1.06),vec3(1.10,1.03,.88),sh),vB,bo);
    float ne=uHiv*vL.z*smoothstep(.22,.80,h)*smoothstep(.42,.85,sh+.25*(bruit(vT*vec2(520.,260.)+vI.w*40.)-.5));c=mix(c,vec3(.78,.84,.92),ne*.80);c=mix(c,vec3(.72,.78,.86),uHiv*vL.y*smoothstep(.45,.95,h)*.35);sh=mix(sh,1.,ne*.5);if(vL.y>.5)c=mix(c,vec3(dot(c,vec3(.3,.5,.2)))*vec3(1.02,1.,1.),.55)*.74;
    float pied=mix(.42,1.,smoothstep(0.,.62,vI.z)),di=max(l*.74+.26,0.)+.16*max(-l,0.)*(1.-bo);
    vec3 k=c*(uAmb*(.42+.33*h)*(.35+.75*sh)*pied*1.18+uSunC*di*sh*vI.x*mix(.5,1.,pied)*1.12);
    gl_FragColor=vec4(sortie(mix(k,uHor,vI.y)),a);}`}; arbreMat=mat(src); arbreCamp=mat(src,{uS0:{value:.046}});
  if(rendu.capabilities.isWebGL2&&rendu.getContext().getContextAttributes().antialias)for(const m of [arbreMat,arbreCamp]){ m.alphaToCoverage=true; m.defines={LISSE:1}; }
  const cw=R.gw/GX, ch=R.gh/GY, N0=Math.round(cw*ch/1e4/(S0*S0)); let g=20261223; const al=()=>{ g=g+0x6D2B79F5|0; let t=Math.imul(g^g>>>15,1|g); t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; };
  const pg=new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3), mod=v=>v-Math.floor(v);
  for(let q=0;q<GY;q++) for(let p=0;p<GX;p++){ const A=[],Q=[],ox=al(), oy=al(); let lo=1e9,hi=0;
    for(let i=0;i<N0;i++){ // le hasard domine : aucun alignement, même vu de loin
      const e=1.15/Math.sqrt(i+1), x=(p+mod(ox+i*.7548776662+(al()-.5)*e))*cw, y=(q+mod(oy+i*.5698402909+(al()-.5)*e))*ch, c=canopee(x,y), u=al(); if(c<2.6||dansCP(x,y)) continue; const a=haut(x,y), w=essence(x,y); lo=Math.min(lo,a); hi=Math.max(hi,a);
      let t=0,z=u*w.reduce((a,b)=>a+b,0); if(z<=0) t=u<.4?0:u<.7?4:5; else while(t<7&&(z-=w[t])>0) t++; A.push(X(x),(a-R.z0)/100,Z(y),t*64+c); Q.push(i/N0,distV(x,y)); }
    if(Q.length) planter(A,Q,lo,hi,X((p+.5)*cw),Z((q+.5)*ch),Math.hypot(cw,ch)/200); }
}
// ---------- milieux humides : une grille fixée au terrain, dont seule la partie proche de la caméra est dessinée ; chaque plant garde donc toujours sa place et sa taille
const herbiers=[];
function marais(hc,ha){
  if(!rendu.capabilities.isWebGL2) return; const h=new Float32Array(H.length); for(let i=0;i<h.length;i++) h[i]=(H[i]-R.z0)/100; const tZ=new THREE.DataTexture(h,R.nx,R.ny,THREE.RedFormat,THREE.FloatType); tZ.minFilter=tZ.magFilter=THREE.NearestFilter; tZ.needsUpdate=true; const tR=planche(hc,ha);
  const src={side:THREE.DoubleSide,transparent:true,blending:THREE.NoBlending,extensions:{derivatives:true,shaderTextureLOD:true},vertexShader:`attribute vec2 aG;uniform sampler2D tO,tM,tF;uniform highp sampler2D tZ;uniform float uPx,uCe,uN,uRa,uBu,uGr;uniform vec2 uCo;varying vec2 vT,vF;varying vec3 vC,vB,vS,vH,vL;varying vec4 vI;
    uint ha(uvec2 q){q*=uvec2(1597334677u,3812015801u);uint n=(q.x^q.y)*1597334677u;return n^(n>>15);} float al(inout uint n){n=n*747796405u+2891336453u;uint w=((n>>((n>>28)+4u))^n)*277803737u;return float((w>>22)^w)*2.3283064e-10;}
    float sol(vec2 p){vec2 q=clamp((p+uDim)/(2.*uDim),0.,1.)*vec2(${R.nx-1}.,${R.ny-1}.);ivec2 i=ivec2(min(floor(q),vec2(${R.nx-2}.,${R.ny-2}.)));vec2 f=q-vec2(i);float b=texelFetch(tZ,i+ivec2(1,0),0).r,c=texelFetch(tZ,i+ivec2(0,1),0).r;if(f.x+f.y<=1.){float a=texelFetch(tZ,i,0).r;return a+f.x*(b-a)+f.y*(c-a);}float d=texelFetch(tZ,i+ivec2(1,1),0).r;return d+(1.-f.x)*(c-d)+(1.-f.y)*(b-d);}
    void main(){gl_Position=vec4(2.,2.,2.,1.);vec2 id=aG+uN*floor((uCo/uCe-aG)/uN+.5);uint n=ha(uvec2(ivec2(id)+ivec2(9000+int(uGr)*777,9000)));float r1=al(n),r2=al(n),r3=al(n),r4=al(n),r5=al(n),r6=al(n);vec2 p=(id+vec2(r1,r2))*uCe;
    if(any(greaterThan(abs(p),uDim-.02)))return;vec2 g=(p+uDim)/(2.*uDim),t=vec2(g.x,1.-g.y);vec3 M=texture2D(tM,t).rgb,F=texture2D(tF,t).rgb;float to=bruit(p*3.3+7.),hb=M.g*5.1,pr=uBu>.5?smoothstep(.45,2.7,hb)*(.45+.9*to)+.03*M.r:min(1.,M.r*1.2)*(1.-.35*smoothstep(1.2,3.,hb))*mix(1.,smoothstep(.40,.72,bruit(p*7.7+1.))*.70+.05,uHiv);if(r3>pr*step(.05,M.r))return;
    float eau=F.b*42.5,route=F.g*42.5-4.,nu=0.,dia,ht,col;float rui=M.b*21.25-4.;if(eau>.25||rui<1.)return;
    if(uBu>.5){ht=clamp((hb*1.05+.55)*(.62+.85*r4),.9,4.4);dia=clamp(ht*(.95+.55*r5),1.2,4.6);nu=max(uHiv,step(.93,r6)*uAut)>.5?1.:0.;col=(r5<.5?0.:1.)+nu*2.;}
    else{float zo=bruit(p*2.1+3.)*.65+bruit(p*7.)*.35;bool q=(rui<5.&&r5<.40)||(zo>.66&&r5<.45);col=q?7.:zo<.42?(r5<.72?6.:5.):(r5<.55?4.:r5<.86?5.:6.);ht=(q?1.9:col>5.5?.78:1.18)*(.78+.45*r4);dia=(q?1.9:3.25)*(.78+.46*r6);ht*=mix(.92,.50,uHiv);}
    if(route<dia*.42+.3||rui<dia*.50+.4)return;ht*=.01*(1.+(uEx-1.)*.42);dia*=.01;
    vec3 b=vec3(p.x,sol(p)*uEx-.0008-dia*.03,p.y),m=b+vec3(0.,ht*.5,0.),z=cameraPosition-m;float D=length(z);z/=D;float li=uRa*mix(uBu>.5?.55:.34,.92,sqrt(fract(r1*13.7+r6*5.3))),vu=smoothstep(li*1.05,li*.93,D)*smoothstep(.02,.10,D-dia)*uFor;if(vu<.02)return;
    vec3 dr=normalize(vec3(z.z,0.,-z.x)+vec3(1e-5,0.,0.)),up=cross(z,dr);float pc=(r3*7.-floor(r3*7.)-.5)*.10,cp=cos(pc),sp=sin(pc);vec3 R=dr*cp+up*sp,V=up*cp-dr*sp;
    float e=asin(clamp(z.y,-1.,1.))*57.3+(r2-.5)*9.,rf=smoothstep(17.,26.,e)+smoothstep(40.,49.,e)+smoothstep(63.5,72.5,e),ra=min(floor(rf),2.),ct=sqrt(max(0.,1.-z.y*z.y)),st=abs(z.y),hy=(ht*ct+dia*st)*.53,hx=dia*.54,fl=r1<.5?-1.:1.;
    vec3 w=m+R*position.x*hx+V*position.y*hy+z*min(max(dia*.30,D*.004),D*.3);vT=vec2((col+.5+position.x*fl*.494)/8.,(ra+.5-position.y*.494)/4.);vF=vec2(vu,rf-ra);
    vL=vec3(clamp(log2(max(256./max(hy*2.*uPx/D,.5),256./max(hx*2.*uPx/D,.5)))-.7,0.,5.),nu,uBu);vS=vec3(dot(uSun,R)*fl,dot(uSun,V),dot(uSun,z));vH=vec3(R.y*fl,V.y,z.y);float q=length(w-cameraPosition)/uFd;vI=vec4(texture2D(tO,g).r,(1.-exp(-pow(q,1.6)))*.72,position.y*.5+.5,r2);
    float pl=smoothstep(.34,.66,bruit(p*100./34.)*.6+bruit(p*100./11.)*.4);
    if(uBu>.5){vC=mix(mix(vec3(.062,.112,.034),vec3(.112,.158,.050),r4),vec3(.098,.128,.072),step(.72,r5));vec3 au=r6<.30?vec3(.150,.084,.050):r6<.56?vec3(.180,.132,.060):r6<.80?vec3(.112,.074,.048):vec3(.108,.116,.052);vC=mix(vC,au*(.8+.45*r4),uAut);vB=mix(vec3(.080,.071,.064),vec3(.104,.084,.075),nu*r5);if(nu>.5)vC=vB;}
    else{vec3 ve=mix(vec3(.105,.165,.038),vec3(.190,.205,.062),r4),pa=mix(vec3(.300,.262,.105),vec3(.375,.310,.150),r4);vC=mix(ve,pa,pl*.46*(col>6.5?.25:1.));vC=mix(vC,mix(vec3(.255,.190,.070),vec3(.360,.245,.108),r4)*(col>6.5?.9:1.),uAut*.88);vC=mix(vC,mix(vec3(.330,.285,.205),vec3(.440,.395,.300),r4),uHiv);vB=col>6.5?vec3(.150,.082,.045):mix(vC*1.05,vec3(.270,.205,.112),.50);}
    vC*=mix(vec3(.80,.82,.80),vec3(1.22,1.19,1.14),r6);
    gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}`,
    fragmentShader:`uniform sampler2D tR;varying vec2 vT,vF;varying vec3 vC,vB,vS,vH,vL;varying vec4 vI;void main(){vec4 t=texture2DLodEXT(tR,vT,vL.x);if(vF.y>.01)t=mix(t,texture2DLodEXT(tR,vT+vec2(0.,.25),vL.x),vF.y);float a=t.a*(1.+.26*vL.x),fi=max(vL.y,1.-vL.z);
    #ifdef LISSE
      a=mix(clamp((a-.40)/max(fwidth(a),.34)+.5,0.,1.),clamp(a*mix(1.25,.86,vL.y),0.,1.),fi);a=clamp(a+(h21(floor(gl_FragCoord.xy))-.5)*.24*step(.03,a),0.,1.);if(vF.x<.99)a*=clamp(vF.x+(h21(floor(gl_FragCoord.xy)+3.)-.5)*.22,0.,1.);if(a<.07)discard;
    #else
      if(a<mix(.40,.12+.5*h21(floor(gl_FragCoord.xy)),fi)||vF.x<h21(floor(gl_FragCoord.xy)+3.))discard;
    #endif
    vec3 n=vec3(t.gb*2.-1.,0.);n.z=sqrt(max(0.,1.-dot(n.xy,n.xy)));float bo=(1.-smoothstep(.245,.30,t.r))*(1.-vL.y),sh=mix(clamp((t.r-.26)/.74,0.,1.)*1.22,min(1.,t.r*3.4),bo),h=dot(n,vH),l=dot(n,vS);sh=mix(sh,t.r,vL.y);
    vec3 c=mix(vC*mix(vec3(.88,.96,1.02),vec3(1.10,1.04,.90),sh),vB,bo);float ne=uHiv*smoothstep(.30,.85,h)*smoothstep(.30,.75,sh)*(1.-.55*vL.z);c=mix(c,vec3(.78,.84,.92),ne*.70);c=mix(c,vec3(.74,.80,.88),uHiv*smoothstep(.22,.02,vI.z)*(1.-vL.z)*.85);
    float pied=mix(mix(.50,1.,smoothstep(0.,.5,vI.z)),1.,uHiv*.6),di=max(l*.62+.38,0.)+.20*max(-l,0.);
    vec3 k=c*(uAmb*(.44+.32*h)*(.40+.72*sh)*pied*1.2+uSunC*di*(.12+.88*sh)*vI.x*mix(.55,1.,pied)*1.12);gl_FragColor=vec4(sortie(mix(k,uHor,vI.y)),a);}`};
  const L=[[1,.105,PETIT?120:190,1],[1,.052,PETIT?130:200,2],[0,.046,PETIT?144:210,3],[0,.0235,PETIT?168:240,4]];
  for(const [bu,ce,N,k] of L){ const A=new Float32Array(N*N*2); for(let j=0,i=0;j<N;j++) for(let a=0;a<N;a++){ A[i++]=a; A[i++]=j; } const g=new THREE.InstancedBufferGeometry(); g.setAttribute('position',pgA); g.setIndex([0,1,2,0,2,3]); g.setAttribute('aG',new THREE.InstancedBufferAttribute(A,2)); g.instanceCount=N*N;
    const ra=N*ce/2/.60, m=mat(src,{tZ:{value:tZ},tR:{value:tR},uCe:{value:ce},uN:{value:N},uRa:{value:ra},uBu:{value:bu},uGr:{value:k},uCo:{value:new THREE.Vector2()}}); if(rendu.getContext().getContextAttributes().antialias){ m.alphaToCoverage=true; m.defines={LISSE:1}; } const o=new THREE.Mesh(g,m); o.frustumCulled=false; o.renderOrder=2.5; scene.add(o); herbiers.push({o,m,ra}); }
}
const dv=new THREE.Vector3(); function semer(){ if(!herbiers.length) return; const c=cam.position, h=c.y-solY(clamp(c.x,-W2,W2),clamp(c.z,-D2,D2)); cam.getWorldDirection(dv); for(const b of herbiers){ b.o.visible=U.uFor.value>0&&h<b.ra*.96; b.m.uniforms.uCo.value.set(c.x+dv.x*b.ra*.58,c.z+dv.z*b.ra*.58); } }
const fru=new THREE.Frustum(), pm=new THREE.Matrix4(), sph=new THREE.Sphere(); let qk=1;
let qualite=1;
function densite(){ // chaque arbre garde sa taille ; seul le palier de distance décide combien on en dessine
  pm.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse); fru.setFromProjectionMatrix(pm); const c=cam.position, s0=U.uS0.value, k0=(PETIT?4.2:3.4)*qualite*2*Math.tan(cam.fov*DEG/2)/innerHeight, V=[]; let n=0;
  for(const b of bosquets){ sph.center.set(b.x,(b.lo+b.hi)/2*ex,b.z); sph.radius=b.r+(b.hi-b.lo)/2*ex; b.o.visible=U.uFor.value>0&&fru.intersectsSphere(sph); if(b.o.visible){ b.d=Math.max(0,sph.center.distanceTo(c)-sph.radius); V.push(b); } }
  U.uK.value=k0; U.uPx.value=innerHeight*dpr/(2*Math.tan(cam.fov*DEG/2)); V.sort((a,b)=>a.d-b.d); V.forEach((b,i)=>{ const u=clamp((b.d-50)/130,0,1), l=clamp(Math.floor(Math.log2(Math.max(1e-6,k0*b.d/(b.s0||s0)))-1.2*u*u*(3-2*u)),0,11); b.o.renderOrder=1+i*.001; b.g1.instanceCount=b.c[l]; n+=b.c[l]; }); M3.arbres=n;
}

// ---------- maisons, fenêtres la nuit, ligne électrique, socle, ciel
let toits,lueurs,soleil,hemi,nuitM=[];
function maisons(B,T){ // empreintes officielles, couleur de toit prise sur l'orthophoto
  const v=[[-.5,0,-.5],[.5,0,-.5],[.5,0,.5],[-.5,0,.5],[-.5,.6,-.5],[.5,.6,-.5],[.5,.6,.5],[-.5,.6,.5],[-.5,1,0],[.5,1,0],[-.56,.55,-.58],[.56,.55,-.58],[.56,.55,.58],[-.56,.55,.58],[-.56,1.03,0],[.56,1.03,0]], geo=f=>{ const P=[]; for(const a of f) for(const i of a) P.push(...v[i]); const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.computeVertexNormals(); return g; };
  const mur=geo([[3,2,6,3,6,7],[1,0,4,1,4,5],[0,3,7,0,7,4,4,7,8],[2,1,5,2,5,6,6,5,9]]), toit=geo([[13,12,15,13,15,14],[11,10,14,11,14,15]]), mk=g=>{ const m=new THREE.InstancedMesh(g,new THREE.MeshLambertMaterial({side:THREE.DoubleSide}),B.length); m.frustumCulled=false; terre.add(m); return m; }, M=mk(mur), O=mk(toit), o=new THREE.Object3D(), L=[], murs=['#e9e2d0','#d8cdb6','#b9a283','#8c6a4a','#c7ccc9','#a7afb0','#efece4','#7d5b41'], c=new THREE.Color(), ne=srgb('#eef3f8');
  B.forEach(([x,y,a,b,r,hb],i)=>{ const h=(haut(x,y)-R.z0)/100; o.position.set(X(x),h-.004,Z(y)); o.rotation.y=r; o.scale.set(a*.0105,hb?clamp(hb*.0125,.032,.6):clamp(b*.0062,.032,.08),b*.0105); o.updateMatrix(); M.setMatrixAt(i,o.matrix); O.setMatrixAt(i,o.matrix); M.setColorAt(i,srgb(murs[(i*7+(i>>3))%8])); if(i%5) L.push(X(x),h+clamp(b*.0062,.032,.08)+.05,Z(y)); });
  toits=h=>{ T.forEach((k,i)=>O.setColorAt(i,c.copy(srgb(k)).lerp(ne,h?.86:0))); if(O.instanceColor) O.instanceColor.needsUpdate=true; for(const m of mToits){ m.map=h?null:m.userData; m.color.set(h?0xe6edf4:0xffffff); m.needsUpdate=true; } }; toits(0);
  const k=document.createElement('canvas'); k.width=k.height=64; const g=k.getContext('2d'), d=g.createRadialGradient(32,32,1,32,32,32); d.addColorStop(0,'#fff3d0'); d.addColorStop(.18,'#ffcf7acc'); d.addColorStop(1,'#ff9a3000'); g.fillStyle=d; g.fillRect(0,0,64,64);
  const q=new THREE.BufferGeometry(); q.setAttribute('position',new THREE.Float32BufferAttribute(L,3)); lueurs=new THREE.Points(q,new THREE.PointsMaterial({map:new THREE.CanvasTexture(k),size:.62,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,opacity:0})); lueurs.frustumCulled=false; lueurs.renderOrder=4; terre.add(lueurs);
}
let SOUS='', KB=1; function socle(){
  KB=clamp(Math.min(W2,D2)/26,.2,1); const e=2.4*KB, h=8*KB, w=W2*2+e*2, d=D2*2+e*2, face=(l,grand)=>{ const c=document.createElement('canvas'); c.width=grand?4096:2560; const s=c.width/l; c.height=Math.round(h*s); const g=c.getContext('2d'), u=c.height;
      g.fillStyle='#efe5cd'; g.fillRect(0,0,c.width,u); g.fillStyle='#22343b'; g.textAlign='center'; g.font=`600 ${u*.50}px "Cormorant Garamond",Georgia,serif`; if('letterSpacing' in g) g.letterSpacing=u*.09+'px'; { let k=.50; const t=PQ.titre.toUpperCase(); while(k>.16&&g.measureText(t).width>c.width*.9){ k*=.93; g.font=`600 ${u*k}px "Cormorant Garamond",Georgia,serif`; } g.fillText(t,c.width/2,u*.60); }
      g.fillStyle='#8c1f19'; if('letterSpacing' in g) g.letterSpacing=u*.03+'px'; g.font=`600 ${u*.17}px "EB Garamond",Georgia,serif`; { let k=.17; while(k>.05&&g.measureText(SOUS).width>c.width*.9){ k*=.93; g.font=`600 ${u*k}px "EB Garamond",Georgia,serif`; } g.fillText(SOUS,c.width/2,u*.85); }
      const t=new THREE.CanvasTexture(c); t.encoding=THREE.sRGBEncoding; t.anisotropy=8; return new THREE.MeshLambertMaterial({map:t}); }, uni=c=>new THREE.MeshLambertMaterial({color:srgb(c)});
  const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),[face(d),face(d),uni('#e3d9bf'),uni('#8f8873'),face(w,1),face(w,1)]); m.position.y=-h/2-.02; scene.add(m);
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(900,40,24),mat({side:THREE.BackSide,depthWrite:false,depthTest:false,vertexShader:'varying vec3 d;void main(){d=position;vec4 p=projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.);gl_Position=p.xyww;}',
    fragmentShader:`varying vec3 d;void main(){vec3 n=normalize(d),c=ciel(n);if(n.y>0.&&uNuit>0.){vec3 q=n*190.;vec3 i=floor(q);float k=h21(i.xy+i.z*7.3);c+=uNuit*step(.9965,k)*smoothstep(.55,.1,length(fract(q)-.5))*smoothstep(0.,.25,n.y)*(.35+.65*h21(i.yz));}
      c=mix(c,uNad*(1.-.35*smoothstep(-.55,-1.,n.y)),smoothstep(.015,-.30,n.y));gl_FragColor=vec4(sortie(c)+(h21(gl_FragCoord.xy)-.5)/200.,1.);}`}))); const f=scene.children[scene.children.length-1]; f.renderOrder=-9; f.frustumCulled=false;
  soleil=new THREE.DirectionalLight(0xffffff,1); hemi=new THREE.HemisphereLight(0xffffff,0x8a8468,1); scene.add(soleil,soleil.target,hemi);
}

// ---------- heure et saison
const SAIS={ete:[21.5,13.03],aut:[-5,12.73],hiv:[-20,12.11]}; let sais='ete', heure=16.5, fondu={aut:0,hiv:0};
const CLE=[[-18,'#050a16','#0c1626','#000000',0,'#22304c',.42,'#071411'],[-7,'#152344','#3c3f5e','#000000',0,'#43507a',.50,'#0a1a17'],[-1,'#33507f','#d98d68','#ff7a3a',.0,'#7d86a6',.62,'#10261f'],[3,'#456fa4','#efb27c','#ff9b52',1.35,'#8f9dba',.66,'#15312a'],[10,'#4a82ba','#e6d3b4','#ffca8e',2.25,'#9fb4cb',.70,'#1b3c33'],[25,'#3f7fc0','#c2d8e2','#ffe7c6',2.75,'#a9c1d6',.74,'#1f453a'],[65,'#3878bd','#bcd6e4','#fff2dd',2.95,'#b0c8dc',.78,'#214a3e']];
const lire2=h=>{ const c=srgb(h); return [c.r,c.g,c.b]; };
function lumiere(rapide){
  const [dec,midi]=SAIS[sais], la=PQ.lat0*DEG, de=dec*DEG, ha=(heure-midi-midiV)*15*DEG, se=Math.sin(la)*Math.sin(de)+Math.cos(la)*Math.cos(de)*Math.cos(ha), el=Math.asin(se), az=Math.atan2(-Math.sin(ha)*Math.cos(de),Math.sin(de)*Math.cos(la)-Math.cos(de)*Math.sin(la)*Math.cos(ha)), e=el/DEG;
  const d=v3(Math.sin(az)*Math.cos(el),Math.sin(el),-Math.cos(az)*Math.cos(el)); U.uDisq.value.copy(d); let i=1; while(i<CLE.length-1&&CLE[i][0]<e) i++; const a=CLE[i-1],b=CLE[i],t=clamp((e-a[0])/(b[0]-a[0]),0,1), m=(k,n)=>{ const p=lire2(a[k]),q=lire2(b[k]),x=n?a[n]:1,y=n?b[n]:1; return v3(...p.map((v,j)=>v*x+(q[j]*y-v*x)*t)); };
  U.uZen.value.copy(m(1)); U.uHor.value.copy(m(2)); U.uNad.value.copy(m(7)); U.uAmb.value.copy(m(5,6)); U.uNuit.value=clamp((-e-3)/7,0,1);
  if(e>-2){ U.uSun.value.copy(d); if(d.y<.03){ U.uSun.value.y=.03; U.uSun.value.normalize(); } U.uSunC.value.copy(m(3,4)); } else { U.uSun.value.set(-.45,.62,.64).normalize(); U.uSunC.value.set(.10,.14,.24).multiplyScalar(clamp((-e-2)/8,0,1)*1.3); }
  soleil.position.copy(U.uSun.value).multiplyScalar(100); const c=U.uSunC.value, A=U.uAmb.value; soleil.color.setRGB(c.x,c.y,c.z); soleil.intensity=.42; hemi.color.setRGB(A.x,A.y,A.z); hemi.groundColor.setRGB(A.x*.55,A.y*.52,A.z*.45); hemi.intensity=1.5;
  const n=clamp(A.y*1.1+c.y*.3,.1,1); nuitM.forEach(q=>q.color.copy(q.userData).multiplyScalar(n)); lueurs.material.opacity=clamp((4-e)/7,0,1)*.95; lueurs.visible=lueurs.material.opacity>0; 
  $('hv').textContent=`${Math.floor(heure)} h ${String(Math.round(heure%1*60)).padStart(2,'0')}`; ombres(); ombresCamp(); sale=true;
}
let tomb=0; const setHeure=h=>{ heure=h; if(!tomb) tomb=requestAnimationFrame(()=>{ tomb=0; lumiere(); }); };
function setSaison(k){ sais=k; for(const b of $('saison').children) b.setAttribute('aria-pressed',b.dataset.s==k); toits(k=='hiv'); const a={aut:U.uAut.value,hiv:U.uHiv.value}, t0=performance.now(); fondu=t=>{ const u=CALME?1:clamp((t-t0)/900,0,1); U.uAut.value=a.aut+((k=='aut')-a.aut)*u; U.uHiv.value=a.hiv+((k=='hiv')-a.hiv)*u; sale=true; if(u==1) fondu=null; }; lumiere(); }

// ---------- étiquettes
const PIN='<span>Le camp</span><svg viewBox="0 0 38 48"><path d="M19 47C15 38 3 31 3 18a16 16 0 0 1 32 0c0 13-12 20-16 29z" fill="#b8382a" stroke="#fff6e4" stroke-width="2"/><path d="M9.5 19 19 10.5 28.500 19M12.500 17.500V26h13v-8.500" fill="none" stroke="#fff6e4" stroke-width="2.400" stroke-linejoin="round" stroke-linecap="round"/><path d="M17 26v-5h4v5" fill="#fff6e4"/></svg>';
function etiquettes(L){ for(const l of L){ const d=document.createElement('div'); d.className=l.k+(l.p==1?' g':''); if(l.k=='camp') d.innerHTML=PIN; else d.textContent=l.t; $('noms').append(d); noms.push({...l,d,h:l.k=='lac'?l.z:haut(l.x,l.y)}); } noms.sort((a,b)=>a.p-b.p); mesurer(); }
const mesurer=()=>noms.forEach(n=>{ n.w=n.d.offsetWidth; n.ht=n.d.offsetHeight; });
let KS=1; const SEUIL=[0,0,20,30,52,85,190], pv=v3(); let voir=true, alt=null;
const cache=(x,y,z)=>{ const c=cam.position, dx=c.x-x, dy=c.y-y, dz=c.z-z, l=Math.hypot(dx,dy,dz), top=TOP*ex+.05; let s=.4;
  while(s<l){ const px=x+dx/l*s, py=y+dy/l*s, pz=z+dz/l*s; if(py>top||Math.abs(px)>W2||Math.abs(pz)>D2) return false; if(solY(px,pz)>py+.05) return true; s+=Math.max(.18,s*.06); } return false; };
function placer(){
  const w=innerWidth,h=innerHeight,occ=[],liste=alt?[alt,...noms]:noms, bas=$('bas').offsetTop+20, f=h/2/Math.tan(cam.fov*DEG/2); { const b=placerMoi(w,h); if(b) occ.push(b); }
  for(const n of liste){ const x=X(n.x),z=Z(n.y),y=Y(n.h)+(n.k=='alt'?0:n.k=='camp'?.05:n.k=='lac'?.08:.32); pv.set(x,y,z); const dist=pv.distanceTo(cam.position), km=f*10/dist; if(n.k=='camp'&&dist<2.6){ n.d.classList.toggle('on',n.on=false); continue; } pv.project(cam);
    const px=(pv.x+1)/2*w, py=(1-pv.y)/2*h, x0=px-n.w/2, y0=n.k=='camp'?py-n.ht:n.k=='alt'?py-n.ht+9:n.k=='som'?py-8:py-n.ht/2, fixe=n.k=='camp'||n.k=='alt';
    let ok=(voir||fixe)&&pv.z<1&&km>SEUIL[n.p]*(n.k=='route'?.95:KS)&&px>-20&&px<w+20&&py>0&&y0+n.ht<bas;
    if(ok&&n.k!='alt'){ if(x0<2||x0+n.w>w-2||y0<4||(y0<136&&x0<250)||(y0<COIN.b&&x0+n.w>COIN.g)) ok=false; else if(!fixe) ok=!occ.some(o=>x0<o[2]&&x0+n.w>o[0]&&y0<o[3]&&y0+n.ht>o[1]); }
    if(ok&&n.k!='camp') ok=!cache(x,y+.03,z); if(ok) occ.push([x0-5,y0-3,x0+n.w+5,y0+n.ht+3]);
    if(n.on!==ok){ n.on=ok; n.d.classList.toggle('on',ok); } if(ok||n.vu) n.d.style.transform=`translate(${x0.toFixed(1)}px,${y0.toFixed(1)}px)`; n.vu=ok; }
}

// ---------- orthophoto fine : 24 x 14 cases de 600 m à 59 cm, gardées dans une seule texture qui suit la vue
const FN=PETIT?3:4, FT=1024; let minut, fen=null, SOL=new Set(), paquets=new Map(), attente=0; const cases=new Map();
function peindre(i,tex){ const a=i%NC%FN,b=(i/NC|0)%FN,{rt,sc,ca,m}=fen; rt.viewport.set(a*FT,b*FT,FT,FT); rt.scissor.set(a*FT,b*FT,FT,FT); rt.scissorTest=true; m.uniforms.t.value=tex; m.uniforms.k.value=tex?1:0; const c=rendu.getRenderTarget(); rendu.setRenderTarget(rt); rendu.render(sc,ca); rendu.setRenderTarget(c); }
async function tuileSol(i){ return [await image('s'+i),0,0]; }
function finesse(){
  if(!rendu.capabilities.isWebGL2) return; const D=cam.position.distanceTo(ctl.target); if(D>62) return;
  if(!fen){ const rt=new THREE.WebGLRenderTarget(FN*FT,FN*FT,{generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter,magFilter:THREE.LinearFilter,wrapS:THREE.RepeatWrapping,wrapT:THREE.RepeatWrapping,depthBuffer:false}); rt.texture.anisotropy=PETIT?4:8; const m=new THREE.ShaderMaterial({uniforms:{t:{value:null},k:{value:0},c:{value:new THREE.Vector2()}},depthTest:false,depthWrite:false,vertexShader:'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}',fragmentShader:'varying vec2 u;uniform sampler2D t;uniform float k;uniform vec2 c;void main(){vec2 q=vec2(u.x,1.-u.y)+c*0.;gl_FragColor=k>.5?vec4(texture2D(t,q).rgb,1.):vec4(0.);}'}), sc=new THREE.Scene(); const q=new THREE.Mesh(new THREE.PlaneGeometry(2,2),m); q.frustumCulled=false; sc.add(q); fen={rt,sc,ca:new THREE.Camera(),m}; U.tC.value=rt.texture; }
  const f=v3().copy(ctl.target).lerp(cam.position,clamp(1-6/D,0,.45)), cx=U.uCel.value.x, cy=U.uCel.value.y, ox=clamp(Math.round((f.x+W2)/cx-FN/2),0,NC-FN), oy=clamp(Math.round((f.z+D2)/cy-FN/2),0,MC-FN); U.uFen.value.set(ox,oy,FN);
  const L=[]; for(let b=oy;b<oy+FN;b++) for(let a=ox;a<ox+FN;a++){ const i=b*NC+a, k=a%FN+(b%FN)*FN; if(cases.get(k)===i) continue; cases.set(k,i); peindre(i,null); sale=true; if(SOL.has(i)) L.push([Math.hypot((a+.5)*cx-W2-f.x,(b+.5)*cy-D2-f.z),i,k]); }
  L.sort((a,b)=>a[0]-b[0]); const suite=()=>{ const n=L.shift(); if(!n) return; const [,i,k]=n; if(cases.get(k)!==i) return suite(); attente++; tuileSol(i).then(([im,ca,cb])=>{ if(cases.get(k)===i){ const t=new THREE.Texture(im); fen.m.uniforms.c.value.set(ca,cb); t.minFilter=THREE.LinearFilter; t.generateMipmaps=false; t.needsUpdate=true; peindre(i,t); t.dispose(); sale=true; } }).catch(e=>{ if(cases.get(k)===i) cases.delete(k); console.warn('tuile',i,String(e)); }).finally(()=>{ attente--; suite(); }); };
  for(let n=0;n<4;n++) suite();
}
let grand; const texture=i=>{ const x=new THREE.Texture(i); x.anisotropy=Math.min(PETIT?6:12,rendu.capabilities.getMaxAnisotropy()); x.needsUpdate=true; return x; };

// ---------- caméra
const dir=(az,el)=>v3(Math.sin(az*DEG)*Math.cos(el*DEG),Math.sin(el*DEG),Math.cos(az*DEG)*Math.cos(el*DEG)); // az 0 = vue depuis le sud, 90 = depuis l'est
let vol=null;
function cadre(){ const w=innerWidth,h=innerHeight, hb=innerHeight-$('bas').offsetTop-10, ht=w<700?96:30; cam.aspect=w/h; cam.setViewOffset(w,h,0,(hb-ht)/2,w,h); cam.updateProjectionMatrix(); return (h-hb-ht)/h; }
function ensemble(){
  const large=innerWidth/innerHeight>1.05, az=(large?D2>W2*1.25:W2>D2*1.25)?-79:-20, el=large?36:54, lib=cadre(), d=dir(az,el), t=v3(0,-1.5,0), k=Math.tan(cam.fov*DEG/2), up=v3(0,1,0), r=v3().crossVectors(up,d).normalize(), u=v3().crossVectors(d,r); let D=0;
  for(const x of [-1,1]) for(const z of [-1,1]) for(const y of [-8*KB,TOP*ex*.8]){ const q=v3(x*(W2+2.4*KB),y,z*(D2+2.4*KB)).sub(t), p=q.dot(d); D=Math.max(D,p+Math.abs(q.dot(r))/(k*cam.aspect*(large?.95:.99)),p+Math.abs(q.dot(u))/(k*lib*.97)); }
  return {t,az,el,D}; }
let VUES={tout:['Vue d’ensemble']};
function viser(p){ pause(); const a=etat(), D=clamp(Math.min(a.D*.4,24),.7,24); choix=''; for(const b of $('lieux').children) b.setAttribute('aria-pressed',false); tourner(false); const c={t:p.clone(),az:a.az,el:clamp(a.el,14,62),D:Math.min(D,a.D)}; if(CALME){ poser(c); vol=null; } else vol={a,b:c,s:performance.now(),ms:1150}; sale=true; }
function aller(k,vite){
  pause();
  choix=k; for(const b of $('lieux').children) b.setAttribute('aria-pressed',b.dataset.k==k);
  let c; if(k=='tout') c=ensemble(); else { const [,x_,y_,az,el,D]=VUES[k], x=X(x_), z=Z(y_), p=innerWidth/innerHeight; cadre(); c={t:v3(x,solY(x,z),z),az,el,D:D*(p<.8?1.45:1)}; }
  tourner(false); if(vite||CALME){ poser(c); vol=null; } else { const a=etat(); let q=c.az-a.az; q=((q+540)%360)-180; vol={a,b:{...c,az:a.az+q},s:performance.now(),ms:1900}; } sale=true; }
const etat=()=>{ const o=cam.position.clone().sub(ctl.target),D=o.length(); return {t:ctl.target.clone(),az:Math.atan2(o.x,o.z)/DEG,el:Math.asin(o.y/D)/DEG,D}; };
const poser=c=>{ ctl.target.copy(c.t); cam.position.copy(c.t).addScaledVector(dir(c.az,c.el),c.D); ctl.update(); };
const tourner=o=>{ ctl.autoRotate=o; $('tour').setAttribute('aria-pressed',o); sale=true; };

// ---------- ma position : GPS du téléphone placé en MTM 8 (EPSG:2950), avec mode suivi
let CL,vehicule='auto',moi=null, suivi=false, gps=null, geste=false, cap=null, coursGPS=null, veille=null, halo=null, COIN={g:0,b:222};
let P3=null, DEC=0; // la carte est en NAD83(SCRS) : le GPS (ITRF) est décalé d'environ 1,4 m au Québec
const mtm=(lat,lon)=>{ const q=P3.vers(lon,lat); return [q[0]+R.gw/2+.69,R.gh/2-q[1]+1.22]; };
let msgT=0; const dire=(t,ms)=>{ const b=$('gps'); clearTimeout(msgT); if(b.textContent!==t) b.textContent=t; b.classList.toggle('on',!!t); if(ms) msgT=setTimeout(()=>b.classList.remove('on'),ms); };
const nf=(v,d=0)=>v.toFixed(d).replace('.',',');
function etatGPS(){ const b=$('pos'); b.setAttribute('aria-pressed',suivi&&!!moi); b.classList.toggle('cherche',gps!==null&&!moi); b.classList.toggle('vu',!!moi&&!suivi); b.setAttribute('aria-label',gps===null?'Ma position':!moi?'Arrêter la recherche de ma position':suivi?'Arrêter le suivi':'Reprendre le suivi');
  if(!moi) return; dire(moi.acc>300?`Position approximative, à ± ${moi.acc<1000?nf(moi.acc)+' m':nf(moi.acc/1000,1)+' km'}`:`${suivi?moi.v>1.9?'Suivi':'Suivi activé':'Suivi en pause'} · ${moi.v>1.9?nf(moi.v*3.6)+' km/h · ':''}${nf(haut(moi.bx,moi.by))} m · ± ${nf(Math.max(1,moi.acc))} m`); }
async function garderEcran(){ try{ if(gps!==null&&document.visibilityState=='visible'&&navigator.wakeLock) veille=await navigator.wakeLock.request('screen'); }catch{} }
document.addEventListener('visibilitychange',garderEcran);
function pause(){ if(!suivi) return; suivi=false; etatGPS(); }
function rejoindre(){ suivi=true; choix=''; for(const b of $('lieux').children) b.setAttribute('aria-pressed',false); tourner(false); const a=etat(), x=X(moi.bx), z=Z(moi.by), c={t:v3(x,solY(x,z),z),az:a.az,el:clamp(a.el,24,60),D:clamp(a.D,.8,(innerWidth<innerHeight?2.4:1.9)*(moi.g&&moi.g!='marcheur'?1.45:1))};
  if(CALME){ poser(c); vol=null; } else vol={a,b:c,s:performance.now(),ms:c.t.distanceTo(a.t)>8||a.D>20?1700:800}; sale=true; etatGPS(); }
function position(p){ const c=p.coords, [x,y]=mtm(c.latitude,c.longitude), acc=c.accuracy||0; coursGPS=c.heading!=null&&!isNaN(c.heading)&&c.speed>.7?c.heading:null;
  if(!(x>0&&y>0&&x<R.gw&&y<R.gh)){ const d=Math.hypot(Math.max(0,-x,x-R.gw),Math.max(0,-y,y-R.gh)); if(moi){ moi=null; suivi=false; sale=true; } etatGPS(); dire(`Tu es hors de la carte, à ${d<1000?nf(d)+' m':(d<10000?nf(d/1000,1):nf(d/1000))+' km'} du bord`); return; }
  const tp=p.timestamp||Date.now(); if(!moi){ moi={x,y,bx:x,by:y,acc,fx:x,fy:y,tp,v:c.speed>0?c.speed:0}; engin(); rejoindre(); return; }
  { const dt=(tp-moi.tp)/1000, ds=Math.hypot(x-moi.fx,y-moi.fy); moi.tl=performance.now(); if(dt>.2&&(c.speed!=null||ds>Math.max(3,acc*.3)||dt>4)){ let v=c.speed!=null&&c.speed>=0?c.speed:dt<20&&ds>Math.max(3,acc*.3)?ds/dt:0; if(v>70) v=moi.v; moi.v+=(v-moi.v)*(c.speed!=null?.7:.45); if(ds>2&&dt<20&&moi.v>1.5){ const a=coursGPS!=null?coursGPS*DEG:Math.atan2(x-moi.fx,moi.fy-y); moi.vx=Math.sin(a)*moi.v; moi.vy=-Math.cos(a)*moi.v; moi.tf=performance.now(); if(ds>4) moi.sens=a/DEG; } else moi.vx=moi.vy=0; moi.fx=x; moi.fy=y; moi.tp=tp; } }
  const d=Math.hypot(x-moi.bx,y-moi.by), k=d<Math.max(2,acc*.35)?.25:1; moi.bx+=(x-moi.bx)*k; moi.by+=(y-moi.by)*k; moi.acc=acc; engin(); sale=true; etatGPS(); }
function boussole(e){ let h=typeof e.webkitCompassHeading=='number'?e.webkitCompassHeading:e.absolute&&e.alpha!=null?360-e.alpha:null; if(h==null||isNaN(h)) return; h=(h+((screen.orientation&&screen.orientation.angle)||window.orientation||0)+DEC+720)%360; if(cap!=null&&Math.abs((h-cap+540)%360-180)<4) return; cap=h; if(moi) sale=true; }
function arreterGPS(){ if(gps!==null) navigator.geolocation.clearWatch(gps); gps=null; moi=null; suivi=false; cap=coursGPS=null; removeEventListener('deviceorientationabsolute',boussole); removeEventListener('deviceorientation',boussole); try{ veille&&veille.release(); }catch{} veille=null; dire(''); etatGPS(); sale=true; }
function demarrerGPS(){
  if(!navigator.geolocation){ dire('Cet appareil ne donne pas sa position',6000); return; }
  const ecoute=()=>addEventListener('ondeviceorientationabsolute' in window?'deviceorientationabsolute':'deviceorientation',boussole);
  try{ if(typeof DeviceOrientationEvent!='undefined'&&typeof DeviceOrientationEvent.requestPermission=='function') DeviceOrientationEvent.requestPermission().then(r=>{ if(r=='granted') ecoute(); }).catch(()=>{}); else ecoute(); }catch{}
  gps=navigator.geolocation.watchPosition(position,e=>{ if(e.code==1){ arreterGPS(); dire('Position refusée. Permets la localisation pour ce site dans les réglages de ton navigateur.',9000); } else if(!moi) dire('Signal GPS introuvable, je continue de chercher…'); },{enableHighAccuracy:true,maximumAge:2000,timeout:30000});
  dire('Recherche du signal GPS…'); etatGPS(); garderEcran(); }
function avancer(dt){ if(typeof geste=='number'&&--geste<=0){ geste=false; if(suivi&&moi&&Math.hypot(ctl.target.x-X(moi.x),ctl.target.z-Z(moi.y))>etat().D*.10) pause(); }
  if(!moi) return; { const n=performance.now(); if(moi.v>0&&n-(moi.tl||n)>5000){ moi.v=0; moi.vx=moi.vy=0; sale=true; etatGPS(); } if(moi.g!='marcheur'&&!(moi.v>1.2)&&n-(moi.tv||0)>2000){ moi.tv=n; const a=moi.g; engin(); if(moi.g!=a) sale=true; } } if(moi.vx||moi.vy){ if(performance.now()-moi.tf<1700){ moi.bx=clamp(moi.bx+moi.vx*dt/1000,1,R.gw-1); moi.by=clamp(moi.by+moi.vy*dt/1000,1,R.gh-1); } else moi.vx=moi.vy=0; }
  const dx=moi.bx-moi.x, dy=moi.by-moi.y, l=Math.hypot(dx,dy);
  if(l>.05){ const k=l>400?1:1-Math.exp(-dt/420); moi.x+=dx*k; moi.y+=dy*k; sale=true; if(l<400&&l>.6&&!(moi.v>1.5)){ moi.sens=Math.atan2(dx,-dy)/DEG; } moi.pas=(moi.pas||0)+l*k; moi.va=Math.min(1,l*k/dt*900); } else if(moi.va>0){ moi.va=moi.va<.03?0:moi.va*Math.exp(-dt/220); sale=true; }
  { const h=coursGPS??(moi.g&&moi.g!='marcheur'?moi.sens??cap:cap??moi.sens)??180, q=((h-(moi.h??h)+540)%360)-180; if(moi.h==null) moi.h=h; else if(Math.abs(q)>.6){ moi.h=(moi.h+q*(1-Math.exp(-dt/240))+360)%360; sale=true; } }
  if(suivi&&!vol&&!geste){ const g=ctl.target, x=X(moi.x), z=Z(moi.y), d=v3(x-g.x,solY(x,z)-g.y,z-g.z), n=d.length(); if(n>2e-4){ if(n>.004) d.multiplyScalar(1-Math.exp(-dt/260)); g.add(d); cam.position.add(d); sale=true; } } }
const pm1=v3(); let marcheur=null;
function randonneur(){ // modelé en mètres, face vers +z
  const G=new THREE.Group(), M=(c,m)=>{ const k=srgb(c||'#ffffff'); return new THREE.MeshLambertMaterial(m?{map:m,emissive:new THREE.Color(.20,.20,.20),emissiveMap:m}:{color:k,emissive:k.clone().multiplyScalar(.20)}); };
  const t=document.createElement('canvas'); t.width=t.height=128; { const g=t.getContext('2d'); g.fillStyle='#b32a20'; g.fillRect(0,0,128,128); g.fillStyle='rgba(18,12,14,.55)'; for(let i=0;i<4;i++){ g.fillRect(i*32,0,14,128); g.fillRect(0,i*32,128,14); } g.fillStyle='rgba(240,205,160,.30)'; for(let i=0;i<4;i++){ g.fillRect(i*32+21,0,2,128); g.fillRect(0,i*32+21,128,2); } } const car=new THREE.CanvasTexture(t); car.encoding=THREE.sRGBEncoding; car.wrapS=car.wrapT=THREE.RepeatWrapping; car.repeat.set(3,2); car.anisotropy=8;
  const ch=M('',car), pan=M('#3c4a52'), peau=M('#dba580'), poil=M('#4a2f1f'), tuque=M('#24433a'), creme=M('#efe4cb'), botte=M('#57391f'), semelle=M('#241c17'), sac=M('#66743d'), sacf=M('#4d5a2e'), cuir=M('#6d4524'), rouleau=M('#c27a30'), bois=M('#b98a52');
  const aj=(p,g,m,x=0,y=0,z=0,s,rx=0,ry=0,rz=0)=>{ const o=new THREE.Mesh(g,m); o.position.set(x,y,z); if(s) o.scale.set(...s); o.rotation.set(rx,ry,rz); o.frustumCulled=false; p.add(o); return o; }, ca=(r,l)=>new THREE.CapsuleGeometry(r,l,6,16), sp=r=>new THREE.SphereGeometry(r,20,14), gr=(p,x,y,z)=>{ const o=new THREE.Group(); o.position.set(x,y,z); p.add(o); return o; };
  const cy=(r,l)=>new THREE.CylinderGeometry(r,r,l,14), H_=gr(G,0,0,0);
  aj(H_,new THREE.LatheGeometry([[0,.84],[.165,.85],[.178,.93],[.160,1.06],[.182,1.24],[.196,1.35],[.170,1.44],[.085,1.50],[0,1.51]].map(q=>new THREE.Vector2(...q)),26),ch,0,0,0,[1,1,.68]);
  aj(H_,cy(.168,.045),cuir,0,.915,0,[1.05,1,.72]); aj(H_,new THREE.TorusGeometry(.078,.026,10,20),ch,0,1.505,0,[1,1,.9],Math.PI/2); aj(H_,ca(.052,.07),peau,0,1.54,.005);
  const T=gr(H_,0,1.67,.012); aj(T,sp(.104),peau,0,0,0,[.90,1.14,1]); aj(T,sp(.094),poil,0,-.046,.018,[.98,.86,.96]); aj(T,sp(.074),peau,0,.012,.043,[.98,.72,.90]); aj(T,sp(.018),peau,0,.004,.108,[.9,1.1,1]); aj(T,sp(.100),poil,0,.012,-.016,[.97,1.05,.98]);
  aj(T,new THREE.SphereGeometry(.112,22,12,0,Math.PI*2,0,Math.PI/2),tuque,0,.040,-.004,[.97,1.22,1.02]); aj(T,new THREE.TorusGeometry(.101,.022,10,26),creme,0,.050,-.004,[.98,1.03,1.25],Math.PI/2); aj(T,sp(.036),creme,0,.192,-.004);
  const K_=gr(H_,0,0,0);
  // sac à dos
  aj(K_,ca(.150,.23),sac,0,1.20,-.205,[1.04,1,.62]); aj(K_,sp(.158),sacf,0,1.345,-.205,[1.03,.52,.68]); aj(K_,ca(.085,.08),sacf,0,1.10,-.295,[1.15,1,.55]); for(const k of [-1,1]){ aj(K_,ca(.045,.12),sacf,k*.170,1.12,-.205); aj(K_,ca(.017,.27),cuir,k*.105,1.31,.118,[1,1,.8],-.10); aj(K_,ca(.017,.12),cuir,k*.110,1.475,-.02,[1,1,.8],Math.PI/2); }
  aj(K_,ca(.064,.27),rouleau,0,1.475,-.215,0,0,0,Math.PI/2); for(const k of [-.1,.1]) aj(K_,new THREE.TorusGeometry(.066,.008,8,18),cuir,k,1.475,-.215,0,0,Math.PI/2);
  const J=[-1,1].map(k=>{ const h=gr(H_,k*.088,.90,0); aj(h,ca(.086,.27),pan,0,-.19,0); const g=gr(h,0,-.42,0); aj(g,ca(.066,.25),pan,0,-.16,0); aj(g,ca(.072,.10),botte,0,-.30,0); aj(g,ca(.057,.135),botte,0,-.405,.045,[1.05,1,.92],Math.PI/2); aj(g,ca(.058,.140),semelle,0,-.438,.045,[1.08,1,.50],Math.PI/2);
    const q=gr(g,0,-.462,.05); aj(q,new THREE.TorusGeometry(.125,.013,8,30),bois,0,0,0,[1,2.5,1],Math.PI/2); aj(q,new THREE.CircleGeometry(.12,24),new THREE.MeshLambertMaterial({color:srgb('#d8b98a'),transparent:true,opacity:.55,side:THREE.DoubleSide}),0,0,0,[1,2.45,1],-Math.PI/2); return {h,g,q}; });
  const B=[-1,1].map(k=>{ const e=gr(H_,k*.205,1.395,0); e.rotation.z=k*.13; aj(e,ca(.062,.20),ch,0,-.125,0); const g=gr(e,0,-.285,0); aj(g,ca(.050,.18),ch,0,-.115,0); aj(g,cy(.052,.03),creme,0,-.215,0); aj(g,sp(.050),peau,0,-.262,0,[.85,1.15,1]); return {e,g}; });
  const baton=gr(B[1].g,0,-.262,.045); aj(baton,cy(.015,1.36),bois,0,-.36,0); aj(baton,sp(.026),cuir,0,.32,0);
  const pose=(ph,a)=>{ [0,1].forEach(i=>{ const s=ph+i*Math.PI; J[i].h.rotation.x=-Math.sin(s)*.50*a+(i?.07:-.05)*(1-a); J[i].g.rotation.x=Math.max(0,Math.cos(s))*.85*a+.05; B[i].e.rotation.x=Math.sin(s)*.42*a+(i?-.30:.04); B[i].g.rotation.x=i?-.85+.25*Math.sin(s)*a:-.28-.18*a; }); baton.rotation.x=-(B[1].e.rotation.x+B[1].g.rotation.x)-.06+.22*Math.sin(ph)*a; H_.position.y=-.025*a*Math.abs(Math.sin(ph)); H_.rotation.x=.05*a; T.rotation.x=-.04*a; };
  // ombre douce au sol et faisceau de direction
  const o=document.createElement('canvas'); o.width=o.height=64; { const g=o.getContext('2d'), d=g.createRadialGradient(32,32,2,32,32,31); d.addColorStop(0,'rgba(8,14,10,.75)'); d.addColorStop(.45,'rgba(8,14,10,.42)'); d.addColorStop(1,'rgba(8,14,10,0)'); g.fillStyle=d; g.fillRect(0,0,64,64); }
  const om=new THREE.Mesh(new THREE.PlaneGeometry(1.5,1.5).rotateX(-Math.PI/2),new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(o),transparent:true,depthWrite:false,depthTest:false})); om.renderOrder=6.2; om.frustumCulled=false;
  const n=14, fg=new THREE.BufferGeometry(), C=[], I=[]; for(let i=0;i<=n;i++){ const b=1-Math.abs(i/n*2-1)**2.4; for(const v of [.62,.30,0]) C.push(1,.86,.52,v*b); if(i) for(let k=0;k<2;k++){ const a=(i-1)*3+k, c=i*3+k; I.push(a,a+1,c,c,a+1,c+1); } } fg.setAttribute('position',new THREE.BufferAttribute(new Float32Array((n+1)*9),3)); fg.setAttribute('color',new THREE.Float32BufferAttribute(C,4)); fg.setIndex(I); const fa=new THREE.Mesh(fg,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide})); fa.renderOrder=6.1; fa.frustumCulled=false;
  G.traverse(m=>{ if(m.isMesh){ m.renderOrder=7; m.material.transparent=true; } }); scene.add(G,om,fa); return {G,om,fa,n,pose,J,H_,B,T,baton,K_,aj}; }
// ---------- engins, modelés en mètres, avant vers +z
// ---------- pickup 4 portes, en mètres (5,88 × 2,03 × 1,95), avant vers +z ; aucune marque
function pickup(MS,THREE_){ const T=THREE_, G=new T.Group(), v=(x,y,z)=>new T.Vector3(x,y,z), li=(a,b,t)=>a+(b-a)*t, cl=(x,a,b)=>Math.min(b,Math.max(a,x)), ss=(a,b,x)=>{ const t=cl((x-a)/(b-a),0,1); return t*t*(3-2*t); };
  const peint=MS('#8f1a14',.30,.28,1.25), plast=MS('#1b1d1f',.0,.72,.5), chrome=MS('#d5d9db',.95,.16,1.3), alu=MS('#aeb4b8',.85,.30,1.2), pneu=MS('#17181a',0,.88,.35), noir=MS('#0c0d0e',0,.95,.1), cuir=MS('#33302d',0,.8,.3), tapis=MS('#26282a',0,.92,.3), rouge=MS('#a30f0c',.0,.18,1.1), ambre=MS('#d97a16',0,.25,1), plaque=MS('#e9edf2',0,.5,.6), verre=MS('#0f171b',.0,.05,1.7), optique=MS('#8f9ba3',.55,.12,1.5);
  verre.transparent=true; verre.opacity=.66; verre.side=T.DoubleSide; optique.emissive=new T.Color(1,.93,.74); optique.emissiveIntensity=.10; rouge.emissive=new T.Color(.16,.0,.0);
  const add=(g,m,x=0,y=0,z=0,p=G)=>{ const o=new T.Mesh(g,m); o.position.set(x,y,z); p.add(o); return o; };
  // coque en sections : pts(z) donne le demi-profil, du bas du flanc jusqu'au centre
  const coque=(zs,pts,m,p=G,ouvert)=>{ const A=[],I=[]; let n=0; zs.forEach((z,i)=>{ const q=pts(z); n=q.length; const d=[...q,...(ouvert?q:q.slice(0,-1)).slice().reverse().map(([x,y])=>[-x,y])], w=d.length; for(const [x,y,dz] of d) A.push(x,y,z); if(i) for(let k=1;k<w;k++){ if(ouvert&&k==n) continue; const a=i*w+k,b=a-1,c=a-w,e=c-1; I.push(a,c,b,b,c,e); } }); const g=new T.BufferGeometry(); g.setAttribute('position',new T.Float32BufferAttribute(A,3)); g.setIndex(I); g.computeVertexNormals(); m.side=T.DoubleSide; return add(g,m,0,0,0,p); };
  const bouche=(z,q,m,s)=>{ const S=new T.Shape(); [...q,...q.slice(0,-1).reverse().map(([x,y])=>[-x,y])].forEach(([x,y],i)=>i?S.lineTo(x,y):S.moveTo(x,y)); S.closePath(); const g=new T.ShapeGeometry(S); return add(g,m,0,0,z); };
  const rb=(a,b,c,r)=>{ const S=new T.Shape(),x=a/2-r,y=b/2-r; S.moveTo(-x,-b/2); S.lineTo(x,-b/2); S.quadraticCurveTo(a/2,-b/2,a/2,-y); S.lineTo(a/2,y); S.quadraticCurveTo(a/2,b/2,x,b/2); S.lineTo(-x,b/2); S.quadraticCurveTo(-a/2,b/2,-a/2,y); S.lineTo(-a/2,-y); S.quadraticCurveTo(-a/2,-b/2,-x,-b/2); const e=Math.min(r*.6,c*.3), g=new T.ExtrudeGeometry(S,{depth:c-2*e,bevelEnabled:true,bevelSize:0,bevelThickness:e,bevelSegments:2,curveSegments:5}); g.translate(0,0,-(c-2*e)/2); return g; };
  const bx=(m,x,y,z,a,b,c,r=.02,p=G)=>add(rb(a,b,c,Math.min(r,a*.49,b*.49)),m,x,y,z,p), tb=(m,P,r,p=G,s=20)=>{ const c=new T.CatmullRomCurve3(P.map(q=>v(...q)),false,'catmullrom',.15); return add(new T.TubeGeometry(c,s,r,7),m,0,0,0,p); };
  const ZA=1.84, ZR=-1.84, RA=.525, yA=.435, bas=z=>{ for(const c of [ZA,ZR]){ const d=Math.abs(z-c); if(d<RA) return Math.max(.50,yA+Math.sqrt(RA*RA-d*d)); } return .50; };
  const larg=z=>1.0*(1-.115*Math.pow(ss(2.0,2.86,z),1.6))*(1-.03*ss(-2.5,-3.0,z)), ailes=z=>{ let e=0; for(const c of [ZA,ZR]) e=Math.max(e,ss(.86,.52,Math.abs(z-c))); return e*.028; };
  const zz=(a,b,ex=[])=>{ const s=new Set(ex); for(let z=a;z<=b+1e-6;z+=.05) s.add(+z.toFixed(3)); for(const c of [ZA,ZR]) for(let k=0;k<=36;k++){ const z=c+RA*Math.sin((k/36-.5)*Math.PI)*.9999; if(z>a&&z<b) s.add(+z.toFixed(4)); } s.add(a); s.add(b); return [...s].filter(z=>z>=a&&z<=b).sort((p,q)=>p-q); };
  const flanc=(z,yt)=>{ const w=larg(z), a=ailes(z), y0=bas(z), Y=y=>Math.max(y,y0+.001); const base=[[w*.955+a,y0],[w*.985+a,Y(.62)],[w*.998+a,Y(.78)],[w+a*.8,Y(.94)],[w*.996+a*.5,Y(1.02)],[w*.972+a*.2,Y(1.07)],[w*.968,Y(1.13)]]; return base; };
  const haut=z=>z>1.02?li(1.265,1.215,Math.pow(cl((z-1.02)/1.76,0,1),1.7))-.055*Math.pow(ss(2.58,2.84,z),2):1.265;
  // avant et cabine
  coque(zz(-1.30,2.84,[2.80,2.82,2.77]),z=>{ const y=haut(z), w=larg(z), cr=z>1.02?.030+.012*ss(1.2,2.0,z):.0, q=flanc(z,y); return [...q,[w*.955,y-.045],[w*.930,y-.012],[w*.895,y+.002],[w*.74,y+cr*.30],[w*.70,y+cr*.75],[w*.40,y+cr*.95],[0,y+cr]]; },peint);
  // benne : flanc, rebord, paroi intérieure, plancher
  coque(zz(-2.96,-1.315),z=>{ const w=larg(z), y=1.335, q=flanc(z,y); return [...q,[w*.962,1.25],[w*.955,y-.02],[w*.935,y],[w*.87,y-.004]]; },peint,G,1); for(const k of [-1,1]){ bx(plast,k*.905,1.338,-2.13,.075,.018,1.62,.008); bx(tapis,k*.855,1.10,-2.13,.03,.46,1.62,.01); add(new T.CylinderGeometry(.50,.50,.17,26,1,false,-Math.PI/2,Math.PI),tapis,k*.77,.82,ZR).rotation.z=Math.PI/2; } bx(tapis,0,.87,-2.13,1.70,.05,1.62,.01); bx(tapis,0,1.10,-1.33,1.74,.46,.04,.01);
  // hayon, face arrière
  bx(peint,0,.985,-2.955,1.66,.66,.075,.03); bx(plast,0,1.325,-2.955,1.66,.022,.085,.008); bx(plast,0,1.20,-3.0,.30,.075,.02,.02); for(const k of [-1,1]){ const o=bx(rouge,k*.905,1.05,-2.945,.155,.44,.085,.03); bx(optique,k*.905,.965,-2.99,.10,.07,.01,.01); } bx(peint,0,.80,-2.93,1.90,.34,.05,.03);
  // pare-chocs, calandre, phares
  bx(chrome,0,.585,-3.03,1.92,.20,.16,.05); bx(plast,0,.695,-3.02,1.20,.03,.17,.01); bx(plaque,0,.60,-3.115,.30,.15,.012,.01); bx(noir,0,.45,-2.98,.09,.09,.22,.01);
  const F=2.80; bx(plast,0,.88,F-.02,1.70,.54,.10,.05); bx(noir,0,.80,ZA,1.26,.56,1.5,.02); bx(noir,0,.68,ZR,1.26,.34,1.3,.02); bx(chrome,0,1.105,F+.035,1.16,.045,.05,.02); bx(chrome,0,.735,F+.040,1.10,.045,.05,.02); for(const k of [-1,1]) bx(chrome,k*.56,.91,F+.035,.05,.36,.05,.02); for(let i=0;i<4;i++) bx(i==1?chrome:plast,0,.805+i*.077,F+.045,1.07,.030,.035,.012); bx(noir,0,.91,F+.02,1.08,.33,.03,.02);
  for(const k of [-1,1]){ const o=bx(optique,k*.735,.975,F+.005,.27,.20,.11,.03); o.rotation.y=k*.24; const q=bx(chrome,k*.735,.855,F+.012,.27,.022,.10,.01); q.rotation.y=k*.24; const c=add(new T.SphereGeometry(.058,18,12),chrome,k*.70,.97,F+.035); c.scale.z=.6; const a=bx(ambre,k*.878,.965,F-.07,.05,.16,.12,.015); a.rotation.y=k*.55; }
  { const o=bx(chrome,0,.60,F+.075,1.84,.20,.17,.06); bx(plast,0,.585,F+.165,.98,.085,.015,.02); for(const k of [-1,1]){ bx(plast,k*.70,.60,F+.150,.20,.095,.03,.03); add(new T.SphereGeometry(.040,14,10),optique,k*.70,.60,F+.162).scale.z=.4; const a=bx(chrome,k*.90,.60,F-.03,.10,.19,.20,.05); a.rotation.y=k*.5; } bx(plast,0,.455,F+.03,1.66,.10,.16,.04); bx(plaque,0,.625,F+.168,.30,.12,.012,.01); }
  // pavillon : vitres, toit, montants
  const yT=z=>z>.26?li(1.875,1.262,Math.pow((z-.26)/.80,1.08)):z<-1.06?li(1.875,1.262,Math.pow((-1.06-z)/.20,.9)):1.875+.050*Math.sin((z+1.06)/1.32*Math.PI), wT=y=>li(.905,.735,cl((y-1.262)/.62,0,1));
  const sec=(z,d=0)=>{ const y=yT(z)+d, h=Math.max(.002,y-1.262), q=[]; for(let i=0;i<=5;i++){ const yy=1.262+(h-.055*Math.min(1,h/.2))*i/5; q.push([wT(yy)+d,yy]); } const yb=q[5][1],w=q[5][0]; q.push([w-.022,li(yb,y,.55)],[w-.060,li(yb,y,.86)],[w-.13,y],[w*.45,y+.012],[0,y+.018]); return q; };
  const zc=[]; for(let z=-1.26;z<1.0601;z+=.04) zc.push(+z.toFixed(3)); zc.push(1.06,.26,-1.06); zc.sort((a,b)=>a-b); coque(zc,z=>sec(z,-.004),verre).renderOrder=9;
  { const z2=[]; for(let z=-1.10;z<=.3001;z+=.05) z2.push(z); coque(z2,z=>sec(z,.007).slice(5),peint); bx(rouge,0,1.90,-1.125,.30,.022,.02,.008); }
  for(const k of [-1,1]){ const L=(m,a,b,r,s)=>{ const o=tb(m,[a,b],r,G,2); if(s) o.scale.set(...s); return o; };
    tb(peint,[[k*.892,1.262,1.055],[k*.815,1.60,.640],[k*.742,1.868,.262]],.034); tb(peint,[[k*.742,1.868,.262],[k*.752,1.885,-.40],[k*.742,1.862,-1.06]],.028);
    // montant arrière large et montant central
    { const A=[[.912,1.262,-1.275],[.912,1.262,-1.02],[.748,1.862,-.985],[.748,1.862,-1.085]].map(p=>[k*p[0],p[1],p[2]]), g=new T.BufferGeometry(); g.setAttribute('position',new T.Float32BufferAttribute([...A[0],...A[1],...A[2],...A[0],...A[2],...A[3]],3)); g.computeVertexNormals(); const m=peint.clone(); m.side=T.DoubleSide; add(g,m); } tb(plast,[[k*.905,1.262,-.05],[k*.748,1.862,-.06]],.030);
    tb(chrome,[[k*.915,1.272,.98],[k*.920,1.272,-1.02]],.0095,G,4);
    // portes : joints, poignées ; marchepied
    for(const z of [1.02,-.05]) tb(noir,[[k*(larg(z)*.972+.004),1.255,z],[k*(larg(z)+.004),.95,z],[k*(larg(z)*.987+.004),.60,z-.01]],.0055,G,10); tb(noir,[[k*.976,1.255,-1.06],[k*1.004,.98,-1.07],[k*1.003,.84,-1.16]],.0055,G,10); tb(noir,[[k*.990,.59,1.0],[k*.990,.59,-1.18]],.0055,G,3); tb(noir,[[k*.985,1.33,-1.308],[k*1.004,.95,-1.308],[k*.990,.52,-1.308]],.007,G,8);
    for(const z of [.09,-.92]){ bx(peint,k*1.008,1.055,z,.030,.034,.17,.012); bx(noir,k*.997,1.055,z,.012,.05,.11,.012); } bx(plast,k*.955,.455,-.05,.17,.055,2.35,.02); bx(plast,k*1.004,.735,-.05,.022,.060,2.02,.012);
    // rétroviseur
    bx(plast,k*.985,1.315,.86,.13,.030,.06,.01); { const o=bx(peint,k*1.10,1.385,.855,.17,.20,.10,.04); const m=bx(chrome,k*1.10,1.385,.800,.14,.17,.010,.03); }
    // contour des ailes et bavettes
    for(const c of [ZA,ZR]){ const P=[]; for(let i=0;i<=14;i++){ const a=.05+i/14*(Math.PI-.10), z=c+Math.cos(a)*(RA+.012); P.push([k*(larg(z)*.985+ailes(z)+.014),yA+Math.sin(a)*(RA+.012),z]); } const o=tb(plast,P,.024,G,26); bx(noir,k*.93,.40,c-.60,.24,.30,.018,.01); const w=add(new T.CylinderGeometry(RA+.01,RA+.01,.34,24,1,true,0,Math.PI),noir,k*.80,yA,c); w.material=noir; noir.side=T.DoubleSide; w.rotation.set(0,0,Math.PI/2); w.rotation.order='ZYX'; w.rotation.x=0; } }
  // essuie-glaces, prise d'air, antenne, châssis
  bx(plast,0,1.285,1.075,1.52,.022,.12,.01); for(const x of [-.36,.34]) tb(noir,[[x,1.31,1.05],[x+.34,1.42,.90]],.007,G,3); tb(noir,[[-.62,1.90,-.86],[-.62,2.02,-.98]],.007,G,2); bx(noir,0,.52,0,1.50,.16,5.3,.03); bx(noir,0,.75,-.1,1.60,.44,2.2,.03); tb(alu,[[.55,.42,-1.2],[.60,.42,-2.95]],.035,G,3); add(new T.CylinderGeometry(.075,.075,1.5,14),plast,0,yA,ZR).rotation.z=Math.PI/2;
  // habitacle
  bx(tapis,0,1.02,-.05,1.70,.10,2.2,.03); bx(plast,0,1.26,.82,1.62,.16,.36,.06); for(const x of [-.38,.38]){ bx(cuir,x,1.00,.02,.52,.16,.52,.06); const d=bx(cuir,x,1.29,-.25,.50,.60,.14,.06); d.rotation.x=-.16; bx(cuir,x,1.655,-.33,.27,.15,.10,.05); } bx(cuir,0,1.32,-.96,1.44,.58,.14,.06); { const o=add(new T.TorusGeometry(.175,.016,8,24),noir,.38,1.36,.50); o.rotation.x=-.42; }
  // roues
  const roues=[]; { const pr=[[.262,-.135],[.33,-.146],[.392,-.140],[.418,-.118],[.424,-.07],[.413,-.066],[.413,-.054],[.424,-.05],[.425,0],[.413,.004],[.413,.016],[.424,.02],[.424,.07],[.418,.118],[.392,.140],[.33,.146],[.262,.135]].map(q=>new T.Vector2(...q)), gt=new T.LatheGeometry(pr,46), sc=new T.BoxGeometry(.024,.024,.10), dj=new T.Shape(); dj.absarc(0,0,.268,0,Math.PI*2); for(let i=0;i<6;i++){ const a=i*Math.PI/3, h=new T.Path(), P=[[.105,-.20],[.232,-.345],[.240,0],[.232,.345],[.105,.20]]; P.forEach(([r,t],j)=>{ const x=Math.cos(a+t)*r,y=Math.sin(a+t)*r; j?h.lineTo(x,y):h.moveTo(x,y); }); h.closePath(); dj.holes.push(h); }
    const gj=new T.ExtrudeGeometry(dj,{depth:.03,bevelEnabled:true,bevelSize:.010,bevelThickness:.012,bevelSegments:2,curveSegments:30});
    for(const [k,z] of [[-1,ZA],[1,ZA],[-1,ZR],[1,ZR]]){ const R=new T.Group(); R.position.set(k*.855,.425,z); G.add(R); add(gt,pneu,0,0,0,R).rotation.z=Math.PI/2; for(let i=0;i<30;i++){ const a=i/30*Math.PI*2; for(const s of [-1,1]){ const o=add(sc,pneu,s*.100,Math.cos(a+s*.05)*.418,Math.sin(a+s*.05)*.418,R); o.rotation.x=a; o.scale.set(3.0,1,.42); } } const d=add(gj,alu,k*.098,0,0,R); d.rotation.y=k*Math.PI/2; add(new T.CylinderGeometry(.262,.262,.05,30),noir,k*.040,0,0,R).rotation.z=Math.PI/2; const f=add(new T.CylinderGeometry(.165,.165,.02,26),alu,k*.075,0,0,R); f.rotation.z=Math.PI/2; const bg=add(new T.TorusGeometry(.266,.012,8,36),chrome,k*.130,0,0,R); bg.rotation.y=Math.PI/2; const c=add(new T.CylinderGeometry(.045,.052,.03,18),chrome,k*.140,0,0,R); c.rotation.z=Math.PI/2; for(let i=0;i<6;i++){ const a=i*Math.PI/3+.52; add(new T.CylinderGeometry(.011,.011,.02,8),chrome,k*.137,Math.cos(a)*.078,Math.sin(a)*.078,R).rotation.z=Math.PI/2; } roues.push(R); } }
  // chargement discret : glacière et sac
  bx(MS('#e6e3d8',0,.55,.6),.44,1.075,-1.72,.62,.34,.40,.05); bx(MS('#2f5f8a',0,.5,.6),.44,1.265,-1.72,.64,.06,.42,.03); const sac=add(new T.CapsuleGeometry(.16,.52,6,16),MS('#66743d',0,.85,.4),-.36,1.05,-1.70); sac.rotation.z=Math.PI/2;
  G.optique=optique; G.roues=roues; G.mats=[peint,plast,chrome,alu,pneu,cuir,rouge,ambre,plaque,verre,optique]; return G; }

// ---------- chaloupe de type Verchères, 4,3 × 1,55 m, moteur hors-bord
function chaloupe(MS,THREE_){ const T=THREE_, G=new T.Group(), v=(x,y,z)=>new T.Vector3(x,y,z), li=(a,b,t)=>a+(b-a)*t, cl=(x,a,b)=>Math.min(b,Math.max(a,x));
  const creme=MS('#e9e1cd',.0,.42,.9), vert=MS('#22503f',.0,.35,1.0), verni=MS('#9a5f2c',.0,.38,.9), verniF=MS('#6d3f1c',.0,.5,.6), noir=MS('#17191b',.1,.35,1.1), gris=MS('#8d9499',.7,.35,1), orange=MS('#e0641c',0,.75,.4), cuir=MS('#3a4a35',0,.85,.3);
  const add=(g,m,x=0,y=0,z=0)=>{ const o=new T.Mesh(g,m); o.position.set(x,y,z); G.add(o); return o; }, tb=(m,P,r,s=40)=>add(new T.TubeGeometry(new T.CatmullRomCurve3(P.map(q=>v(...q))),s,r,7),m), bx=(m,x,y,z,a,b,c)=>add(new T.BoxGeometry(a,b,c),m,x,y,z);
  const L=2.15, t=z=>z/L, lg=z=>{ const u=t(z); return u>0?.775*Math.pow(Math.max(0,1-Math.pow(u,2.5)),.66):.775*(1-.16*u*u); }, yg=z=>{ const u=t(z); return .50+.24*Math.pow(Math.max(0,u),2)+.05*u*u; }, yb=z=>{ const u=t(z); return -.10+.46*Math.pow(Math.max(0,u),6)+.03*Math.pow(Math.max(0,-u),3); };
  const P=(z,s,e=0)=>{ const w=Math.max(.012,lg(z)-e), a=yb(z)+e, b=yg(z), q=Math.pow(s,.62); return [w*(s<.62?s/.62*.80:li(.80,1,Math.pow((s-.62)/.38,.8))),li(a,b,s<.62?.26*Math.pow(s/.62,1.7):li(.26,1,(s-.62)/.38))]; };
  const Z=[]; for(let i=0;i<=44;i++) Z.push(-L+2*L*(1-Math.pow(1-i/44,1.35))); Z[44]=L*.9995;
  const nappe=(s0,s1,n,e,m)=>{ const A=[],I=[]; for(const k of [-1,1]) Z.forEach((z,i)=>{ const o=A.length/3; for(let j=0;j<=n;j++){ const [x,y]=P(z,li(s0,s1,j/n),e); A.push(k*x,y,z); } if(i) for(let j=1;j<=n;j++){ const a=o+j,b=a-1,c=a-n-1,d=c-1; k>0?I.push(a,b,c,b,d,c):I.push(a,c,b,b,c,d); } }); const g=new T.BufferGeometry(); g.setAttribute('position',new T.Float32BufferAttribute(A,3)); g.setIndex(I); g.computeVertexNormals(); m.side=T.DoubleSide; add(g,m); };
  nappe(0,.86,14,0,creme); nappe(.86,1,3,-.006,vert); const dedans=verni.clone(); dedans.nom='dedans'; nappe(0,1,14,.022,dedans); dedans.side=T.BackSide;
  const ligne=(s,e,k)=>Z.filter((_,i)=>i%3==0||i==44).map(z=>{ const [x,y]=P(z,s,e); return [k*x,y,z]; });
  for(const k of [-1,1]){ tb(verni,ligne(1,-.012,k),.024,70); for(const s of [.70,.80]) tb(verniF,ligne(s,-.003,k),.006,60); }
  for(let i=0;i<9;i++){ const z=-1.75+i*.40; for(const k of [-1,1]) tb(verniF,[0,.25,.5,.7,.85,.98].map(s=>{ const [x,y]=P(z,s,.030); return [k*x,y,z]; }),.013,14); }
  { const S=new T.Shape(), w=lg(-L), a=yb(-L), b=yg(-L); S.moveTo(-w*.80,a+.15); S.lineTo(0,a); S.lineTo(w*.80,a+.15); S.lineTo(w,b); S.lineTo(-w,b); S.closePath(); add(new T.ExtrudeGeometry(S,{depth:.045,bevelEnabled:false}),verni,0,0,-L); tb(verni,[[0,yb(L*.93),L*.93],[0,.45,L*.995],[0,.82,L*1.004]],.026,14); }
  for(const [z,y] of [[-1.35,.30],[-.10,.31],[1.05,.36]]) { let s=0; while(P(z,s)[1]<y-.02) s+=.01; bx(verni,0,y,z,2*P(z,s,.03)[0],.035,.27); } bx(verniF,0,.045,-.35,.62,.02,2.6);
  // rames, veste, canne, coffre
  for(const k of [-1,1]){ const o=tb(verni,[[k*.36,.37,-1.45],[k*.40,.42,.78]],.021,4); const q=bx(verni,k*.405,.43,1.02,.14,.026,.50); add(new T.CylinderGeometry(.012,.012,.16,8),gris,k*(lg(.45)-.0),yg(.45)+.05,.45); }
  bx(orange,.12,.40,-.08,.34,.10,.24); bx(cuir,-.22,.15,.52,.40,.22,.26); bx(noir,-.22,.27,.52,.42,.025,.28); tb(noir,[[-.30,.36,-.9],[-.42,.72,.6],[-.46,1.05,2.0]],.008,16);
  // moteur
  { const c=add(new T.CapsuleGeometry(.135,.13,6,18),noir,0,.90,-L-.17); c.scale.set(.92,1,1.35); bx(gris,0,.735,-L-.16,.20,.05,.32); const l=add(new T.CylinderGeometry(.055,.045,.72,12),noir,0,.38,-L-.17); l.scale.z=1.6; bx(noir,0,.02,-L-.20,.03,.02,.30); bx(gris,0,.52,-L-.03,.18,.24,.10); tb(noir,[[0,.80,-L],[.08,.80,-L+.30],[.16,.79,-L+.62]],.020,8); }
  G.mats=[creme,vert,verni,verniF,noir,gris,orange,cuir,dedans]; G.coupe=[creme,vert,verniF,noir,gris,verni]; return G; }
// regroupe les pièces par matière : une vingtaine d'appels de dessin au lieu de plusieurs centaines
function fusion(G,sauf,THREE_){ const T=THREE_; G.updateMatrixWorld(true); const inv=new T.Matrix4().copy(G.matrixWorld).invert(), L=new Map(), oter=[]; G.traverse(o=>{ if(!o.isMesh) return; for(let p=o;p&&p!==G;p=p.parent) if(sauf.includes(p)) return; const g=o.geometry.index?o.geometry.toNonIndexed():o.geometry.clone(); g.applyMatrix4(new T.Matrix4().multiplyMatrices(inv,o.matrixWorld)); const k=o.material.uuid; if(!L.has(k)) L.set(k,{m:o.material,P:[],N:[],ord:o.renderOrder}); const e=L.get(k); e.P.push(g.attributes.position.array); e.N.push(g.attributes.normal.array); oter.push(o); });
  for(const o of oter) o.parent.remove(o); const un=A=>{ const n=A.reduce((s,a)=>s+a.length,0), r=new Float32Array(n); let i=0; for(const a of A){ r.set(a,i); i+=a.length; } return r; };
  for(const {m,P,N,ord} of L.values()){ const g=new T.BufferGeometry(); g.setAttribute('position',new T.BufferAttribute(un(P),3)); g.setAttribute('normal',new T.BufferAttribute(un(N),3)); const o=new T.Mesh(g,m); o.renderOrder=ord; o.frustumCulled=false; G.add(o); } }

function engins(P){ const {G,aj}=P, env={}, pm=new THREE.PMREMGenerator(rendu), mats=[];
  const ciel3D=k=>{ if(env[k]) return env[k]; const c=document.createElement('canvas'); c.width=256; c.height=128; const g=c.getContext('2d'), d=g.createLinearGradient(0,0,0,128), h=k=='hiv'; d.addColorStop(0,h?'#5b7ea6':'#3f6fa8'); d.addColorStop(.38,h?'#b9cbdb':'#a9c6df'); d.addColorStop(.495,'#eef3f2'); d.addColorStop(.505,h?'#c9d1d8':k=='aut'?'#5f5230':'#4a5a3c'); d.addColorStop(1,h?'#b4bfc9':'#33382a'); g.fillStyle=d; g.fillRect(0,0,256,128); for(let i=0;i<256;i+=3){ const t=7+Math.abs(Math.sin(i*.7)+Math.sin(i*.23)*.8)*6; g.fillStyle=h?(i%2?'#5d6a68':'#7d8a88'):k=='aut'?['#8a5a20','#6e3a1c','#4a4a26'][i%3]:i%2?'#2f4a2c':'#3d5c33'; g.fillRect(i,64-t,3,t); } g.fillStyle='rgba(255,250,235,.9)'; g.beginPath(); g.arc(70,26,7,0,7); g.fill(); const t=new THREE.CanvasTexture(c); t.mapping=THREE.EquirectangularReflectionMapping; t.encoding=THREE.sRGBEncoding; env[k]=pm.fromEquirectangular(t).texture; t.dispose(); return env[k]; };
  const MS=(c,m,r,e=1)=>{ const o=new THREE.MeshStandardMaterial({color:srgb(c),metalness:m,roughness:r,envMap:ciel3D(sais),envMapIntensity:e}); return o; };
  const E={camion:pickup(MS,THREE),chaloupe:chaloupe(MS,THREE)}; for(const q of E.camion.roues) fusion(q,[],THREE); fusion(E.camion,E.camion.roues,THREE);
  { // format compact : 5,2 × 1,9 × 1,8 m ; on raccourcit entre les roues et aux deux bouts sans déformer les passages de roue
    const N=[[-4,-3.70],[-2.90,-2.60],[-2.38,-2.315],[-1.30,-1.235],[1.02,.969],[1.30,1.129],[2.38,2.209],[2.75,2.487],[4,3.737]], court=z=>{ let i=1; while(i<N.length-1&&z>N[i][0]) i++; const [a,b]=N[i-1],[c,d]=N[i]; return b+(z-a)/(c-a)*(d-b); };
    for(const o of E.camion.children){ if(E.camion.roues.includes(o)) o.position.z=court(o.position.z); else if(o.isMesh){ const P=o.geometry.attributes.position; for(let i=0;i<P.count;i++) P.setZ(i,court(P.getZ(i))); } } E.camion.scale.setScalar(.94); } fusion(E.chaloupe,[],THREE); E.camion.R=E.camion.roues; E.chaloupe.R=[];
  for(const k in E){ G.add(E[k]); E[k].traverse(o=>{ if(!o.isMesh) return; o.frustumCulled=false; o.renderOrder=o.material.opacity<1?7.5:7; o.material.transparent=true; if(!mats.includes(o.material)){ mats.push(o.material); o.material.e0=o.material.envMapIntensity; } }); }
  rendu.localClippingEnabled=true; E.eau=new THREE.Plane(v3(0,1,0),0); E.chaloupe.traverse(o=>{ if(o.isMesh&&E.chaloupe.coupe.includes(o.material)) o.material.clippingPlanes=[E.eau]; });
  { const sl=new THREE.BufferGeometry(); sl.setAttribute('position',new THREE.Float32BufferAttribute([0,.03,1.7, -.75,.03,.9, -2.6,.03,-7.5, -1.6,.03,-7.5, 0,.03,1.7, .75,.03,.9, 2.6,.03,-7.5, 1.6,.03,-7.5, -.42,.03,-2.3, .42,.03,-2.3, .75,.03,-8, -.75,.03,-8],3)); const cl=[]; for(const a of [.6,.5,0,0,.6,.5,0,0,.7,.7,0,0]) cl.push(.86,.93,.96,a); sl.setAttribute('color',new THREE.Float32BufferAttribute(cl,4)); sl.setIndex([0,1,2,0,2,3,4,7,6,4,6,5,8,11,10,8,10,9]); const o=E.sillage=new THREE.Mesh(sl,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,depthWrite:false,side:THREE.DoubleSide})); o.frustumCulled=false; o.renderOrder=6.5; o.position.y=.10; E.chaloupe.add(o); }
  let der=''; E.lumiere=()=>{ const n=U.uNuit.value, f=1-.88*n; if(der!=sais){ der=sais; for(const m of mats) m.envMap=ciel3D(sais); } for(const m of mats) m.envMapIntensity=m.e0*f; E.camion.optique.emissiveIntensity=.08+1.5*n; };
  return E; }
const SIEGE={camion:[.82,-.12,-1.30,1.18,-1.02,-.42,-.12,.357],chaloupe:[.38,-1.36,-1.42,1.30,-.35,-.60,.03,0]}, REF={marcheur:[.0125,34,1.85,5],camion:[.0118,44,5.23,7.5],chaloupe:[.0118,42,4.3,7.5]};
function assis(P,g){ // hanche : hauteur, z ; cuisse, genou ; épaule, coude ; inclinaison du dos ; x
  const [y,z,cu,ge,ep,co,dos,x]=SIEGE[g], a=dos*.55, H=P.H_, e=g=='camion'?.92:1; H.scale.setScalar(e); H.rotation.x=a; H.position.set(x,y-.90*e*Math.cos(a),z-Math.sin(a)*.90*e); [0,1].forEach(i=>{ P.J[i].h.rotation.x=cu-a; P.J[i].g.rotation.x=ge; P.B[i].e.rotation.x=ep-a; P.B[i].g.rotation.x=co; }); if(g=='chaloupe'){ P.B[1].e.rotation.x=.42; P.B[1].g.rotation.x=-.30; } P.T.rotation.x=-a; }
// quel engin ? selon la vitesse, le chemin le plus proche, l'eau et la saison
function choisir(){ if(vehicule!='auto') return vehicule; const v=moi.v||0, hiv=sais=='hiv', eau=CL[clamp(moi.by/R.gh*CH|0,0,CH-1)*CW+clamp(moi.bx/R.gw*CW|0,0,CW-1)]/6, roule=moi.g&&moi.g!='marcheur'&&moi.g!='chaloupe';
  if(!hiv&&eau>Math.max(5,Math.min(moi.acc*.8,18))) return 'chaloupe'; if(v>1.2) moi.arret=performance.now(); if(roule&&performance.now()-(moi.arret||0)>15000) return 'marcheur'; if(v<2.2) return roule?'camion':'marcheur';
  return v>3.6||(roule&&v>=2.2)?'camion':'marcheur'; }
function engin(){ const g=choisir(); if(vehicule!='auto'){ moi.g=g; moi.essai=0; } else if(!moi.g) moi.g=g; else if(g!=moi.g){ if(moi.cand==g) moi.essai++; else { moi.cand=g; moi.essai=1; } if(moi.essai>=(moi.g=='marcheur'?2:g=='marcheur'?1:3)){ moi.g=g; moi.essai=0; } } else moi.essai=0; }
function placerMoi(w,h){ const e=$('moi'); if(!moi){ e.classList.remove('on'); if(marcheur) marcheur.G.visible=marcheur.om.visible=marcheur.fa.visible=false; return null; }
  const x=X(moi.x), z=Z(moi.y), y=solY(x,z); pm1.set(x,y,z).project(cam); const px=(pm1.x+1)/2*w, py=(1-pm1.y)/2*h, ok=!(marcheur&&marcheur.G.visible)&&pm1.z<1&&px>-20&&px<w+20&&py>-20&&py<h+60;
  e.classList.toggle('on',ok); if(ok) e.style.transform=`translate(${px.toFixed(1)}px,${py.toFixed(1)}px)`; return pm1.z<1?[px-20,py-48,px+20,py+6]:null; }
function poserMarcheur(){ const x=X(moi.x), z=Z(moi.y), y=solY(x,z), d=cam.position.distanceTo(pm1.set(x,y,z)); if(!marcheur){ marcheur=randonneur(); marcheur.E=engins(marcheur); } const g_=moi.g||'marcheur', {G,om,fa,n,pose,J,E}=marcheur, vu=d<REF[g_][3]&&!cache(x,y+.05,z); G.visible=om.visible=vu; fa.visible=vu&&(coursGPS??cap??(g_!='marcheur'?moi.sens:null))!=null; if(!vu) return;
  const k=Math.max(REF[g_][0],Math.min(REF[g_][1],innerHeight*REF[g_][1]/560)*d*2*Math.tan(cam.fov*DEG/2)/innerHeight/REF[g_][2]), a=(moi.h+.3)*DEG; G.position.set(x,y,z); G.scale.setScalar(k); const pied=g_=='marcheur', pn=v3(solY(x-.03,z)-solY(x+.03,z),.06,solY(x,z-.03)-solY(x,z+.03)).normalize(); G.quaternion.setFromAxisAngle(v3(0,1,0),Math.PI-a); if(!pied&&g_!='chaloupe') G.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(v3(0,1,0),pn));
  E.camion.visible=g_=='camion'; E.chaloupe.visible=g_=='chaloupe'; marcheur.K_.visible=marcheur.baton.visible=pied; for(const j of J) j.q.visible=pied&&U.uHiv.value>.5;
  if(pied){ marcheur.H_.position.set(0,0,0); marcheur.H_.scale.setScalar(1); pose((moi.pas||0)/(k*100*.72)*Math.PI,moi.va||0); } else { assis(marcheur,g_); E.lumiere(); for(const q of E.camion.R) q.rotation.x=(moi.pas||0)/(k*100*.425); if(g_=='chaloupe'){ E.sillage.visible=(moi.v||0)>1.4; G.position.y-=k*.08; E.eau.constant=-(y+.0004); } }
  fa.material.opacity=pied?1:.35+.65*U.uNuit.value; om.visible=vu&&g_!='chaloupe';
  const g=.03; om.position.set(x,y+k*.02,z); om.scale.set(k*(pied?1:1.9),k,k*(pied?1:4.4)); om.quaternion.setFromUnitVectors(v3(0,1,0),v3(solY(x-g,z)-solY(x+g,z),2*g,solY(x,z-g)-solY(x,z+g)).normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(v3(0,1,0),Math.PI-a));
  if(fa.visible){ const P=fa.geometry.attributes.position; for(let i=0;i<=n;i++) (pied?[.35,1.5,3.6]:g_=='camion'?[2.7,4.7,9.5]:[2.2,3.6,6.5]).forEach((r_,q)=>{ const b=a+(i/n-.5)*1.05, u=clamp(x+Math.sin(b)*r_*k,-W2,W2), t=clamp(z-Math.cos(b)*r_*k,-D2,D2); P.setXYZ(i*3+q,u,solY(u,t)+k*.03,t); }); P.needsUpdate=true; } }
function poserHalo(){ if(moi){ const x=X(moi.x), z=Z(moi.y); U.uMoi.value.set(x,solY(x,z)+.02,z,1); poserMarcheur(); if(!halo){ const g=new THREE.BufferGeometry(), I=[]; g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(65*3),3)); for(let i=1;i<=64;i++) I.push(0,i,i%64+1); g.setIndex(I); halo=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color:srgb('#ffe9b8'),transparent:true,opacity:.16,depthTest:false,depthWrite:false,side:THREE.DoubleSide})); halo.frustumCulled=false; halo.renderOrder=6; scene.add(halo); } } else U.uMoi.value.w=0; if(!halo||!moi) { if(halo) halo.visible=false; return; } const ra=Math.min(moi.acc,1500)/100, x=X(moi.x), z=Z(moi.y); const rp=ra*innerHeight/(cam.position.distanceTo(pm1.set(x,solY(x,z),z))*2*Math.tan(cam.fov*DEG/2)); halo.material.opacity=.15*clamp((innerHeight*.42-rp)/(innerHeight*.25),0,1); halo.visible=rp>16&&halo.material.opacity>.01; if(!halo.visible) return; const P=halo.geometry.attributes.position; for(let i=0;i<=64;i++){ const a=i/64*2*Math.PI, q=clamp(x+(i?Math.cos(a)*ra:0),-W2,W2), t=clamp(z+(i?Math.sin(a)*ra:0),-D2,D2); P.setXYZ(i,q,solY(q,t)+.004,t); } P.needsUpdate=true; }

let finVague=0,dernier=0,avant=0,lent=0,vite=0,vie=0,dpr=1;
function boucle(t){
  requestAnimationFrame(boucle); const dt=t-avant; avant=t;
  if(vol){ const k=Math.min(1,(t-vol.s)/vol.ms), e=k<.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2, {a,b}=vol, m=(p,q)=>p+(q-p)*e, arc=1+.25*Math.sin(Math.PI*k)*Math.min(1,a.t.distanceTo(b.t)/60);
    poser({t:a.t.clone().lerp(b.t,e),az:m(a.az,b.az),el:m(a.el,b.el),D:Math.exp(m(Math.log(a.D),Math.log(b.D)))*arc}); if(k==1) vol=null; sale=true; }
  else ctl.update();
  avancer(Math.min(dt,200)); if(typeof fondu=='function') fondu(t);
  const vague=!CALME&&!M3.fige&&U.uHiv.value<.5&&t<finVague&&t-dernier>30&&cam.position.distanceTo(ctl.target)<45;
  if(sale&&!vague) finVague=t+45000; if(!sale&&!vague) return; const bouge=sale; sale=false; dernier=t;
  // s'adapte à l'appareil : moins de pixels, puis moins d'arbres au loin, si l'image saccade
  if(dt<250&&vie++>8){ if(dt>38) lent++; else if(dt<19) vite++; if(lent+vite>24){ if(lent>14){ if(dpr>1.3){ dpr=Math.max(1.3,dpr*.85); rendu.setPixelRatio(dpr); rendu.setSize(innerWidth,innerHeight,false); } else if(qualite<2) qualite*=1.42; } lent=vite=0; } }
  const g=ctl.target; g.x=clamp(g.x,-W2,W2); g.z=clamp(g.z,-D2,D2); const p=cam.position; if(Math.abs(p.x)<W2+2&&Math.abs(p.z)<D2+2) p.y=Math.max(p.y,solY(p.x,p.z)+clamp(p.distanceTo(g)*.09,.03,.75)); else p.y=Math.max(p.y,-6);
  const D=p.distanceTo(g); cam.near=clamp(D*.05,.012,6); cam.updateProjectionMatrix(); cam.lookAt(g); cam.updateMatrixWorld(); U.uFd.value=D*6+45; U.uPres.value=D; U.uT.value=CALME?0:t/2600; { const c=cam.position, L=PETIT?17:30; for(const b of blocs){ const d=Math.hypot(c.x-b.x,c.z-b.z,Math.max(0,c.y-4))-b.r, v=d<(b.f.visible?L*1.1:L); b.f.visible=v; b.g.visible=!v; } } densite(); semer();
  poserHalo(); rendu.render(scene,cam); placer(); $('aig').setAttribute('transform',`rotate(${etat().az.toFixed(1)})`);
  if(bouge){ clearTimeout(minut); minut=setTimeout(finesse,220); } }

const taille=()=>{ { const c=$('coin').getBoundingClientRect(); COIN={g:c.left-4,b:c.bottom+4}; } rendu.setPixelRatio(dpr); rendu.setSize(innerWidth,innerHeight,false); cadre(); mesurer(); if(choix=='tout'&&!vol) poser(ensemble()); sale=true; };
const setEx=v=>{ const r=v/ex; ex=v; U.uEx.value=v; terre.scale.y=ex; caler(); { const dy=ctl.target.y*(r-1); ctl.target.y+=dy; cam.position.y+=dy; } $('rv').textContent='× '+v.toFixed(1).replace('.',','); lumiere(); };
const M3=window.M3={attente:()=>attente,solY,cases:()=>[...cases].map(([k,i])=>k+':'+i+(SOL.has(i)?'':'x')).join(' ')};

function sources(){ const s=PQ.src, L=[]; if(s.lidar) L.push('Relief'+(s.arbres?' et hauteur des arbres':'')+' : LiDAR, MNEHR, Ressources naturelles Canada (Licence du gouvernement ouvert).'); if(s.mondial) L.push((s.lidar?'Compléments du relief':'Relief')+' : Terrain Tiles (Mapzen, Tilezen et contributeurs).'); const q=[['grhq','eau'],['comb','peuplements'],['mh','milieux humides'],['ortho','photo aérienne'],['aq','chemins forestiers'],['adr','adresses']].filter(v=>s[v[0]]).map(v=>v[1]); if(q.length){ const t=q.length>1?q.slice(0,-1).join(', ')+' et '+q[q.length-1]:q[0]; L.push(t[0].toUpperCase()+t.slice(1)+' : © Gouvernement du Québec (CC BY 4.0).'); } if(s.osm) L.push('Routes, sentiers, bâtiments et noms : © contributeurs OpenStreetMap, OpenMapTiles, OpenFreeMap.'); $('srcs').textContent=L.join(' ');
  $('p-foret').textContent=(s.arbres?'La hauteur des arbres vient du LiDAR.':'Il n’y a pas de LiDAR ici : la hauteur des arbres est inventée.')+(s.comb?' Conifères et feuillus suivent la carte des peuplements ; les essences exactes sont probables, pas relevées.':' Les essences sont illustratives.')+' L’emplacement de chaque arbre est tiré au hasard.'; $('p-sol').textContent=(s.ortho?'Hors forêt, le sol vient de l’orthophoto du Québec. ':'')+'Le grain de très près (gravier, herbe) et les vagues sont simulés.'+(s.adr?' Où il n’y a pas d’empreinte de bâtiment, une maison type est placée à l’adresse.':''); }
$('retour').onclick=()=>{ if(window.parent!==window) window.parent.postMessage({groma3d:'fermer'},location.origin); else history.back(); };
addEventListener('pagehide',()=>{ try{ if(gps!==null) navigator.geolocation.clearWatch(gps); rendu&&(rendu.dispose(),rendu.forceContextLoss()); }catch{} });
async function depart(){
  const id=decodeURIComponent(location.hash.slice(1)); PQ=await ouvrirCarte(id); prog(.12); P3=repere(PQ.lat0,PQ.lon0); R=PQ.relief; NX=R.NX; NY=R.NY; NC=PQ.NC; MC=PQ.MC; ex=R.ex; U.uEx.value=ex; $('relief').value=ex; $('rv').textContent='× '+ex.toFixed(1).replace('.',',');
  const L=PQ.lacs, vo=PQ.voies, N=PQ.noms, B=PQ.bats, to=PQ.toits, ec=PQ.essences, so=PQ.sol, q=new Uint16Array(R.h); H=new Float32Array(q.length); let hm=0; for(let i=0;i<q.length;i++){ H[i]=R.z0+q[i]/65535*R.dz; if(H[i]>hm) hm=H[i]; } TOP=(hm-R.z0)/100+.3; delete R.h;
  { const o=(-73.92-PQ.lon0)/15; midiV=o-Math.round(o*.999); const p=PQ.lat0, l=PQ.lon0; DEC=clamp(-13.7+(-73.9-l)*.62-(p-46.6)*.45,-32,22); if(l<-82) DEC=clamp((-90-l)*.62,-8,24); }
  { const km=v=>(v/1000).toFixed(1).replace('.',','), d=(v,a,b)=>Math.abs(v).toFixed(3).replace('.',',')+'° '+(v>0?a:b); document.title=PQ.titre+' en 3D'; $('titre').textContent=PQ.titre; $('stitre').textContent=`${km(R.gw)} × ${km(R.gh)} km · ${R.z0+1} à ${Math.round(hm)} m`; SOUS=d(PQ.lat0,'N','S')+'  ·  '+d(PQ.lon0,'E','O'); sources(); }
  { const a=Math.max(R.gw,R.gh); GX=Math.max(2,Math.round(R.gw/600)); GY=Math.max(2,Math.round(R.gh/600)); const c=Math.max(12,a/400); ON=Math.max(16,Math.round(R.gw/c)+1); OM=Math.max(16,Math.round(R.gh/c)+1); KS=clamp(a/14400,.35,1); }
  for(const [t,x,y,D] of PQ.vues) VUES['v'+x+'_'+y]=[t,x,y,-24,25,D];
  let nk=0; const im=f=>image(f).then(i=>{ prog(.12+.6*++nk/11); return i; }), [ic,ip,fo,es,mr,ac,aa,de,vg,hc,ha]=await Promise.all(['carte','pentes','foret','essences','marais','arbres.jpg','arbresa.jpg','detail.jpg','vagues.png','herbes.jpg','herbesa.jpg'].map(im));
  W2=R.gw/200; D2=R.gh/200; U.uDim.value.set(W2,D2);
  await Promise.race([Promise.all(['600 40px "Cormorant Garamond"','600 20px "EB Garamond"','italic 600 20px "EB Garamond"','500 20px "EB Garamond"'].map(f=>document.fonts.load(f))),new Promise(r=>setTimeout(r,1500))]).catch(()=>{});
  rendu=new THREE.WebGLRenderer({canvas:$('vue'),antialias:true,powerPreference:'high-performance'}); rendu.outputEncoding=THREE.sRGBEncoding; dpr=Math.min(devicePixelRatio,PETIT?2:1.75);
  scene=new THREE.Scene(); cam=new THREE.PerspectiveCamera(30,1,1,2000); terre=new THREE.Group(); terre.scale.y=ex; scene.add(terre);
  { const c=document.createElement('canvas'); CW=c.width=fo.width; CH=c.height=fo.height; const g=c.getContext('2d',{willReadFrequently:true}); g.drawImage(fo,0,0); const d=g.getImageData(0,0,CW,CH).data; CF=new Uint8Array(CW*CH); CD=new Uint8Array(CW*CH); CL=new Uint8Array(CW*CH); for(let i=0;i<CF.length;i++){ CF[i]=d[i*4]; CD[i]=d[i*4+1]; CL[i]=d[i*4+2]; } EW=c.width=es.width; EH=c.height=es.height; g.drawImage(es,0,0); const f=g.getImageData(0,0,EW,EH).data; EF=new Uint8Array(EW*EH); for(let i=0;i<EF.length;i++) EF[i]=f[i*4]; EC=ec; }
  grand=texture(ic); SOL=new Set(so); U.uCel.value.set(R.gw/100/NC,R.gh/100/MC); for(const [k,i] of [['tD',de],['tV',vg]]){ const t=texture(i); t.wrapS=t.wrapT=THREE.RepeatWrapping; U[k].value=t; } U.tP.value=texture(ip); U.tF.value=texture(fo); U.tM.value=texture(mr);
  hO=new Float32Array(ON*OM); dO=new Uint8Array(ON*OM).fill(255); for(let j=0;j<OM;j++) for(let i=0;i<ON;i++) hO[j*ON+i]=(haut(i/(ON-1)*R.gw,j/(OM-1)*R.gh)-R.z0)/100;
  U.tO.value=new THREE.DataTexture(dO,ON,OM,THREE.RedFormat); Object.assign(U.tO.value,{magFilter:THREE.LinearFilter,minFilter:THREE.LinearFilter,needsUpdate:true});
  ctl=new THREE.OrbitControls(cam,$('vue')); Object.assign(ctl,{enableDamping:true,dampingFactor:.09,rotateSpeed:.55,zoomSpeed:.9,screenSpacePanning:false,minDistance:.16,maxDistance:800,minPolarAngle:.05,maxPolarAngle:1.53,autoRotateSpeed:.55});
  ctl.addEventListener('change',()=>{ sale=true; }); ctl.addEventListener('end',()=>{ geste=28; }); ctl.addEventListener('start',()=>{ geste=true; vol=null; tourner(false); if(choix){ choix=''; for(const b of $('lieux').children) b.setAttribute('aria-pressed',false); } });
  const souffle=v=>{ prog(v); return new Promise(r=>setTimeout(r,16)); }; await souffle(.76); affiner(vo); await souffle(.80); terrain(grand); await souffle(.84); eau(L); voies(vo); maisons(B,to); socle(); await souffle(.90); foret(ac,aa); await souffle(.97); marais(hc,ha); etiquettes(N);
  for(const k in VUES){ const b=document.createElement('button'); b.dataset.k=k; b.setAttribute('aria-pressed',false); b.textContent=VUES[k][0]; $('lieux').append(b); }
  $('lieux').onclick=e=>{ const b=e.target.closest('button'); if(b){ aller(b.dataset.k); b.scrollIntoView({behavior:CALME?'auto':'smooth',inline:'center',block:'nearest'}); } };
  $('pos').onclick=()=>{ if(gps===null) demarrerGPS(); else if(moi&&!suivi) rejoindre(); else arreterGPS(); };
  $('vehic').onchange=e=>{ vehicule=e.target.value; if(moi){ engin(); sale=true; } };
  $('saison').onclick=e=>{ const b=e.target.closest('button'); if(b) setSaison(b.dataset.s); };
  $('heure').oninput=e=>setHeure(+e.target.value); $('relief').oninput=e=>setEx(+e.target.value);
  $('c-foret').onchange=e=>{ U.uFor.value=+e.target.checked; ombresCamp(); sale=true; }; $('c-noms').onchange=e=>{ voir=e.target.checked; sale=true; }; $('c-courbes').onchange=e=>{ U.uCb.value=+e.target.checked; sale=true; };
  $('tour').onclick=()=>{ vol=null; tourner(!ctl.autoRotate); };
  $('nord').onclick=()=>{ tourner(false); const a=etat(); vol={a,b:{...a,t:a.t.clone(),az:Math.round(a.az/360)*360},s:performance.now(),ms:CALME?1:700}; sale=true; };
  const pans=[['info','pan'],['regla','regp']], ouvre=k=>pans.forEach(([b,p])=>{ const o=b==k&&$(p).hidden; $(p).hidden=!o; $(b).setAttribute('aria-expanded',o); }); pans.forEach(([b])=>{ $(b).onclick=()=>ouvre(b); });
  // toucher bref : altitude, hauteur des arbres et position
  let bas=null; const ray=new THREE.Raycaster(), cv=$('vue');
  let tape=null; cv.addEventListener('pointerdown',e=>{ bas=e.isPrimary?{x:e.clientX,y:e.clientY,t:e.timeStamp}:null; ouvre(''); });
  cv.addEventListener('pointerup',e=>{ if(!bas||Math.hypot(e.clientX-bas.x,e.clientY-bas.y)>7||e.timeStamp-bas.t>450) return; bas=null;
    ray.setFromCamera(new THREE.Vector2(e.clientX/innerWidth*2-1,1-e.clientY/innerHeight*2),cam); const h=ray.intersectObjects([...tuiles.map(t=>t.m),...blocs.map(b=>b.f)])[0]; if(alt){ alt.d.remove(); alt=null; } sale=true; if(!h){ tape=null; return; } if(tape&&e.timeStamp-tape.t<380&&Math.hypot(e.clientX-tape.x,e.clientY-tape.y)<36){ tape=null; viser(h.point); return; } tape={x:e.clientX,y:e.clientY,t:e.timeStamp};
    const x=(h.point.x+W2)*100,y=(h.point.z+D2)*100,a=haut(x,y),[lo,la]=P3.inverse(x-R.gw/2,R.gh/2-y),d=document.createElement('div'),f=v=>Math.abs(v).toFixed(4).replace('.',','),c=canopee(x,y);
    d.className='alt'; const o=document.createElement('span'); o.append(`${a.toFixed(0)} m`+(c>2.6?`, arbres de ${c.toFixed(0)} m`:'')); const l=document.createElement('small'); l.style.cssText='display:block;font-weight:500;font-size:13px'; l.textContent=`${f(la)}° ${la>0?'N':'S'}  ${f(lo)}° ${lo>0?'E':'O'}`; if(c>2.6){ const w=essence(x,y), t=w.reduce((a,b)=>a+b,0), n=w.map((v,i)=>[v,i]).sort((a,b)=>b[0]-a[0]).filter(v=>v[0]>.22*t).slice(0,2).map(v=>NOMS_E[v[1]]); if(n.length){ const z=document.createElement('small'); z.style.cssText='display:block;font-weight:500;font-size:14px'; z.textContent=n.join(', '); o.append(z); } } o.append(l); d.append(o); $('noms').append(d); alt={k:'alt',p:0,x,y,h:a,d,w:d.offsetWidth,ht:d.offsetHeight}; });
  cv.addEventListener('keydown',e=>{ const k={ArrowLeft:[-8,0],ArrowRight:[8,0],ArrowUp:[0,4],ArrowDown:[0,-4]}[e.key], z={'+':.85,'=':.85,'-':1.18}[e.key]; if(!k&&!z) return; e.preventDefault(); const a=etat(); vol=null; tourner(false); poser({t:a.t,az:a.az+(k?k[0]:0),el:clamp(a.el+(k?k[1]:0),3,87),D:clamp(a.D*(z||1),3.5,800)}); sale=true; });
  addEventListener('resize',taille); lumiere(); taille(); aller('tout',true); requestAnimationFrame(boucle); $('att').style.opacity=0; setTimeout(()=>$('att').remove(),600);
  Object.assign(M3,{vues:()=>VUES,fines:()=>HF.length/25,mtm,etatMoi:o=>{ Object.assign(moi,o); sale=true; },moi:()=>moi&&{...moi,suivi,cap,coursGPS},aller,etat,poser,setEx,setHeure,setSaison,U,rendu,ensemble,tuiles,ombres,pret:1,set budget(v){budget=v;sale=true},get budget(){return budget}});
}
depart().catch(e=>{ console.error(e); $('attx').textContent=/WebGL/i.test(e)?'Cet appareil ne peut pas afficher la 3D.':/absente/.test(e)?'Cette carte n’est plus dans le téléphone.':'L’ouverture a échoué. Si c’est la première fois, connecte-toi à internet puis réessaie.'; const b=$('barre'); if(b) b.parentNode.remove(); });
}
