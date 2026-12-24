// The canonical Board JSON v1 shape shared by posting and history.
// Field order and defaults here decide the history ID, so every screen
// must build boards through this one place.
export function canonicalObject(o){
 const {id,type,x,y,w,h,color='#214267',text='',src}=o;
 return {id,type,x,y,w,h,color,text,...(type==='image'?{src}:{})};
}
export function canonicalBoard(board,objects=board.objects.map(canonicalObject)){
 const {orientation}=board;
 return {schema:1,demo:true,...(orientation===undefined?{}:{orientation}),objects};
}
