/**
 * How often common words are said, in ten thousand, when somebody makes announcements: counted in 17 talks, only words
 * of the dictionary that were in at least 8 of them, without names. They are written as `wordsOf` in `loose.ts` makes them.
 */
const COUNTS = `
and:495 the:447 you:376 for:350 that:277 our:195 are:168 thi:132 have:129 who:102 pray:98 can:92 church:90
were:73 those:72 but:67 well:64 please:55 want:52 all:51 group:51 there:51 time:50 very:50 your:49 come:48
know:48 with:48 it:47 just:45 been:43 go:43 also:38 here:38 ne:37 week:37 morn:37 get:36 children:36
start:36 new:35 people:35 worship:35 one:34 some:34 through:34 because:33 kid:33 about:32 not:32 over:32
person:32 excit:31 from:31 join:31 continue:30 first:30 like:30 sign:29 cross:28 help:28 year:28 service:28
what:28 growth:28 contact:27 build:27 together:27 now:26 will:26 would:26 adult:25 every:25 them:24
program:23 lot:23 dont:23 page:23 pastor:23 right:22 able:22 ministry:22 remember:22 after:21 month:21
they:21 interest:20 last:20 next:20 past:20 volunteer:20 live:19 welcome:19 home:19 lord:19 young:19 many:18
member:18 out:18 today:18 involv:18 maybe:18 youth:18 event:17 ha:17 love:17 age:17 community:17 school:17
look:17 three:17 god:16 hundr:16 more:16 let:16 still:16 good:15 already:15 course:15 thirty:15 under:15
thank:14 their:14 then:14 twelve:14 way:14 where:14 which:14 see:13 announcement:13 do:13 happen:12 sure:12
actually:12 second:12 weve:12 when:12 any:11 give:11 into:11 launch:11 nine:11 remind:11 two:11 cros:11
day:11 five:11 little:11 mention:11 post:11 praise:11 register:11 return:11 season:11 august:11 even:11
fully:11 how:11 information:11 make:11 meet:11 be:10 call:10 encourage:10 other:10 parent:10 really:10
stuff:10 twenty:10 before:10 dollar:10 grace:10 grade:10 had:10 only:10 take:10 try:10 wa:10 work:10 big:9
club:9 currently:9 feel:9 fund:9 kind:9 link:9 open:9 search:9 spiritual:9 summer:9 dur:9 talk:9 attend:8
bit:8 break:8 couple:8 daily:8 deliver:8 done:8 stream:8 student:8 everyone:8 four:8 generation:8 local:8
name:8 prayer:8 provide:8 registration:8 word:8 youve:8 culture:7 havent:7 proces:7 question:7 upcom:7
available:7 back:7 connect:7 deacon:7 great:7 highlight:7 invite:7 said:7 thousand:7 alway:6 anyth:6 area:6
committee:6 fill:6 final:6 own:6 safety:6 serie:6 each:6 family:6 keep:6 long:6 mail:6 much:6 six:6 team:6
again:6 around:6 beginn:6 cannot:6 consider:6 definitely:6 delay:6 director:6 him:6 ill:6 mean:6 moment:6
serv:6 walk:6 yet:6 content:5 could:5 current:5 donation:5 eight:5 full:5 fun:5 gather:5 hard:5 light:5
order:5 provid:5 speaker:5 these:5 use:5 visit:5 assistant:5 book:5 bridg:5 issue:5 most:5 personal:5
additional:4 both:4 comment:4 fifth:4 gospel:4 outside:4 read:4 say:4 shop:4
`;

export const COMMON_WORDS: ReadonlyMap<string, number> = new Map(
  COUNTS.trim()
    .split(/\s+/)
    .map((entry) => {
      const [word, count] = entry.split(':');
      return [word!, Number(count)];
    }),
);

/** The same for a word that is not in the list. */
export const RARE_WORD = 0.2;
