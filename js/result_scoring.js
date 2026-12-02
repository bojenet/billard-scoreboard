/* Shared result rules for standard tournaments and the Vorgabepokal. */
(function(root){
    'use strict';
    function isVorgabepokal(snapshot) {
        return /vorgabe[\s-]*pokal/i.test(['title','shortCode','discipline','category','tournamentType'].map(key=>String(snapshot?.[key] || '')).join(' '));
    }
    function playerTarget(snapshot, seed) {
        const participant=snapshot?.participants?.find((p,i)=>Number(p.seed ?? p.number ?? i+1)===Number(seed));
        const target=Number(isVorgabepokal(snapshot) ? participant?.ballCount : snapshot?.playingTargetPoints);
        if(!Number.isInteger(target) || target<1 || target>1000000)throw new Error('Für die Vorgabewertung benötigt jeder Spieler eine positive Ballzahl.');
        return target;
    }
    function compare(snapshot, match, result) {
        const score1=Number(result.score1),score2=Number(result.score2);
        // Cross multiplication avoids choosing a winner from rounded percentages.
        const difference=isVorgabepokal(snapshot)
            ? score1*playerTarget(snapshot,match.seed2)-score2*playerTarget(snapshot,match.seed1)
            : score1-score2;
        return difference>0 ? 1 : difference<0 ? 2 : 0;
    }
    function winner(snapshot, match, result) {
        const compared=compare(snapshot,match,result);
        return compared || (match.stage==='final' && [1,2].includes(Number(result.winner)) ? Number(result.winner) : 0);
    }
    function percentage(snapshot,seed,score) {return Number(score)/playerTarget(snapshot,seed)*100;}
    const api={isVorgabepokal,playerTarget,compare,winner,percentage};
    if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ResultScoring=api;
})(typeof globalThis!=='undefined'?globalThis:this);
