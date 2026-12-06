import { useLanguage } from "../design/Language";
import React,{Suspense,useEffect,useMemo,useState} from 'react';
import {Canvas,useLoader,useThree,useFrame} from '@react-three/fiber';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {Box3,Vector3,Plane,Mesh,Material,MeshStandardMaterial} from 'three';
import type {Twin} from '../api/schema';
import {StateCard,ViewBoundary} from '../phase1/shared';
import './style.css';
export function Controls({reset,zoom,rotation,compact=false}:{reset:number;zoom:number;rotation:number;compact?:boolean}) {
 const {camera,gl,invalidate,size}=useThree();
 const controls=useMemo(()=>new OrbitControls(camera,gl.domElement),[camera,gl]);
 useEffect(()=>{controls.enableDamping=true;const change=()=>invalidate();controls.addEventListener('change',change);return()=>{controls.removeEventListener('change',change);controls.dispose()}},[controls,invalidate]);
 useEffect(()=>{camera.position.set(...(compact&&size.width/size.height>1.6?[15,7,18]:[24,14,28]) as [number,number,number]);controls.target.set(0,compact?1:3,0);controls.update();invalidate()},[reset,camera,controls,invalidate,compact,size.width,size.height]);
 useEffect(()=>{if(zoom){camera.position.sub(controls.target).multiplyScalar(zoom>0?.8:1.25).add(controls.target);controls.update();invalidate()}},[zoom,camera,controls,invalidate]);
 useEffect(()=>{if(rotation){const offset=camera.position.clone().sub(controls.target);offset.applyAxisAngle(new Vector3(0,1,0),Math.PI/9);camera.position.copy(controls.target).add(offset);controls.update();invalidate()}},[rotation,camera,controls,invalidate]);
 useFrame(()=>controls.update());return null;
}
function Geometry({url,part,section,onSelect,onParts}:{url:string;part:string;section:number|null;onSelect:(s:string)=>void;onParts:(p:string[])=>void}) {
 const {invalidate}=useThree();
 const gltf=useLoader(GLTFLoader,url);
 const {scene,materials}=useMemo(()=>{const scene=gltf.scene.clone(true),materials:Material[]=[];
 scene.traverse(o=>{if(o instanceof Mesh){const source=Array.isArray(o.material)?o.material:[o.material];const cloned=source.map(m=>{const c=m.clone();materials.push(c);return c});o.material=Array.isArray(o.material)?cloned:cloned[0]}});
 const box=new Box3().setFromObject(scene),center=box.getCenter(new Vector3()),size=box.getSize(new Vector3());const scale=30/Math.max(size.x,size.y,size.z,1);scene.scale.setScalar(scale);scene.position.copy(center.multiplyScalar(-scale));scene.position.y+=3;return {scene,materials}},[gltf]);
 useEffect(()=>{const names=new Set<string>();scene.traverse(o=>{if(o instanceof Mesh)names.add(o.userData.component||o.name.replaceAll('_',' '))});onParts([...names]);return()=>materials.forEach(m=>m.dispose())},[scene,materials,onParts]);
 useEffect(()=>{scene.traverse(o=>{if(o instanceof Mesh){const name=o.userData.component||o.name.replaceAll('_',' ');const mats=Array.isArray(o.material)?o.material:[o.material];mats.forEach(m=>{m.clippingPlanes=section===null?[]:[new Plane(new Vector3(0,0,-1),section)];if(m instanceof MeshStandardMaterial){m.emissive.set(name===part?'#164c71':'#000000');m.emissiveIntensity=name===part?.65:0}m.needsUpdate=true})}});invalidate()},[scene,part,section,invalidate]);
 return <primitive object={scene} dispose={null} onClick={(e:any)=>{e.stopPropagation();onSelect(e.object.userData.component||e.object.name.replaceAll('_',' '))}}/>;
}
const componentName = (name: string) => name.replace(/^(Deck|Girder|Pier|Abutment|Bearing|Arch|Truss|Cable|Tower)(?= |$)/, (part) => ({Deck:"桥面",Girder:"主梁",Pier:"桥墩",Abutment:"桥台",Bearing:"支座",Arch:"拱肋",Truss:"桁架",Cable:"拉索",Tower:"塔柱"})[part] || part);
export default function TwinViewer({twin,large=false}:{twin:Twin;large?:boolean}) {
  const { t } = useLanguage();
 const [reset,setReset]=useState(0),[zoom,setZoom]=useState(0),[section,setSection]=useState(false),[slice,setSlice]=useState(0),[part,setPart]=useState(''),[parts,setParts]=useState<string[]>([]),[rotation,setRotation]=useState(0);
 return <div className={'r-viewer '+(large?'large':'')}>
 <div className="r-view-tools"><button onClick={()=>setRotation(n=>n+1)}>{t("旋转 20°")}</button><button onClick={()=>setReset(n=>n+1)}>{t("重置视角")}</button><button aria-label={t("放大")} onClick={()=>setZoom(n=>Math.abs(n)+1)}>＋</button><button aria-label={t("缩小")} onClick={()=>setZoom(n=>-Math.abs(n)-1)}>−</button><button aria-pressed={section} onClick={()=>setSection(!section)}>{t("剖面")}{section?t("已开启"):t("已关闭")}</button></div>
 {section&&<label className="r-slice">{t("剖切平面 ")}<input aria-label={t("剖切平面位置")} type="range" min="-5" max="5" step=".1" value={slice} onChange={e=>setSlice(Number(e.target.value))}/></label>}
 <div className="r-canvas" aria-label={`${twin.structureType} 3D model. Drag to rotate, scroll to zoom. Use component selector and buttons for keyboard control.`}>
 <ViewBoundary key={twin.url} label={t("glTF 模型")} onRetry={()=>useLoader.clear(GLTFLoader,twin.url)}><Suspense fallback={<StateCard title={t("正在加载 glTF 几何…")}/>}><Canvas frameloop="demand" camera={{position:[24,14,28],near:.1,far:500}} dpr={[1,1.5]} gl={{localClippingEnabled:true}} fallback={<StateCard kind="error" title={t("WebGL 不可用")} description={t("请使用启用了 WebGL 的浏览器。桥梁元数据仍可查看。")}/>}>
 <color attach="background" args={['#edf2f7']}/><ambientLight intensity={1.5}/><directionalLight position={[10,25,20]} intensity={2.5}/><directionalLight position={[-15,10,-10]} intensity={1}/><gridHelper args={[65,32,'#c1ceda','#d9e1e9']}/><Geometry url={twin.url} part={part} section={section?slice:null} onSelect={setPart} onParts={setParts}/><Controls reset={reset} zoom={zoom} rotation={rotation}/></Canvas></Suspense></ViewBoundary>
 </div>
 <label className="r-component">{t("构件 ")}<select value={part} onChange={e=>setPart(e.target.value)}><option value="">{t("请选择构件")}</option>{parts.map(p=><option key={p} value={p}>{componentName(p)}</option>)}</select></label>
 {part&&<p className="r-part" role="status"><strong>{part}</strong> {t(" · 可选择构件查看几何，当前模型未附经核实的材料属性。")}</p>}
 <p className="r-caption">{twin.geometrySource==='illustrative'?t("示意几何 · 未按实测比例绘制"):t("实测几何")} · glTF · v{twin.version} {t(" · 暂无分析结果")}</p>
 </div>
}
