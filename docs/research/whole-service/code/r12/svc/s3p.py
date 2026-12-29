"""Words lost or late: does the detector still find every part, and nothing false? Reference = its own answer on the clean words, once checked by reading."""
import random,sys,statistics as st,collections; import det3; from det import words as W0
P=dict(dec=(3,),nov=(4,),hum=(4,True),n09=(3,),o05=(3,),s28=(4,),o19=(3,),o26=(4,)); D=[]
